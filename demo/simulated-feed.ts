// In-browser simulated tick and chaos feed for static demo usage without a server.

import type { Bar, Tick } from '../src/index';
import type { ChaosConfig, FeedClient, FeedHandlers } from './ws-feed';

const MIN_MS = 60_000;
const SEVEN_DAYS_MIN = 7 * 24 * 60;
const SYMBOL_BASE: Record<string, number> = {
  'BTC-USD': 42_500,
  'ETH-USD': 2_450,
};

function hashInt(n: number): number {
  let x = n | 0;
  x = ((x >>> 16) ^ x) * 0x45d9f3b;
  x = ((x >>> 16) ^ x) * 0x45d9f3b;
  x = (x >>> 16) ^ x;
  return (x >>> 0) / 0x100000000;
}

function symbolSeed(symbol: string): number {
  let h = 2166136261;
  for (let i = 0; i < symbol.length; i++) {
    h ^= symbol.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h | 0;
}

function priceAt(symbol: string, tMs: number): number {
  const base = SYMBOL_BASE[symbol] ?? 1000;
  const seed = symbolSeed(symbol);
  const mins = tMs / MIN_MS;
  const wave =
    Math.sin(mins * 0.015 + (seed & 0xff)) * (base * 0.012) +
    Math.sin(mins * 0.07 + ((seed >>> 8) & 0xff)) * (base * 0.004) +
    Math.cos(mins * 0.23) * (base * 0.0015);
  const secBucket = Math.floor(tMs / 1000);
  const noise = (hashInt(seed ^ secBucket) - 0.5) * (base * 0.0008);
  return Math.max(1, Number((base + wave + noise).toFixed(2)));
}

function generateBar(symbol: string, bucketMs: number): Bar {
  const seed = symbolSeed(symbol) ^ (Math.floor(bucketMs / MIN_MS) | 0);
  const open = priceAt(symbol, bucketMs);
  const close = priceAt(symbol, bucketMs + MIN_MS - 1000);
  const p1 = priceAt(symbol, bucketMs + 15_000);
  const p2 = priceAt(symbol, bucketMs + 40_000);
  const high = Number((Math.max(open, close, p1, p2) * (1 + hashInt(seed + 1) * 0.0006)).toFixed(2));
  const low = Number((Math.min(open, close, p1, p2) * (1 - hashInt(seed + 2) * 0.0006)).toFixed(2));
  const volume = Number((5 + hashInt(seed + 3) * 45).toFixed(2));
  return { time: bucketMs, open, high, low, close, volume };
}

export class SimulatedFeed implements FeedClient {
  #handlers: FeedHandlers;
  #symbol = 'BTC-USD';
  #chaos: ChaosConfig = { duplicatePct: 0, outOfOrderPct: 0 };
  #droppedMinuteBucket = -1;
  #intervalId: number | null = null;
  #timers = new Set<number>();
  #seq = 0;
  #lastBarTime = 0;
  #subGen = 0;
  #historyAbort: AbortController | null = null;
  #destroyed = false;

  constructor(handlers: FeedHandlers) {
    this.#handlers = handlers;
  }

  async start(symbol: string): Promise<void> {
    this.#symbol = symbol;
    this.#subGen++;
    const gen = this.#subGen;
    this.#handlers.onConnectionState('connected');
    await this.#loadHistory(symbol, gen);
    if (!this.#destroyed && gen === this.#subGen) {
      this.#startTickLoop();
    }
  }

  async setSymbol(symbol: string): Promise<void> {
    this.#symbol = symbol;
    this.#subGen++;
    const gen = this.#subGen;
    this.#lastBarTime = 0;
    this.#clearPendingTimers();
    await this.#loadHistory(symbol, gen);
  }

  setChaos(chaos: ChaosConfig): void {
    this.#chaos = { ...chaos };
  }

  dropMinute(): void {
    this.#droppedMinuteBucket = Math.floor(Date.now() / MIN_MS) * MIN_MS + MIN_MS;
  }

  killConnection(): void {
    if (this.#destroyed) return;
    this.#stopTickLoop();
    this.#handlers.onConnectionState('reconnecting');

    const disconnectAt = this.#lastBarTime || Date.now() - 5 * MIN_MS;
    const timer = window.setTimeout(async () => {
      this.#timers.delete(timer);
      if (this.#destroyed) return;
      const bars = await this.fetchHistory(this.#symbol, disconnectAt, Date.now());
      if (this.#destroyed) return;
      if (bars.length > 0) {
        this.#lastBarTime = bars[bars.length - 1].time;
        this.#handlers.onBackfill(bars);
      }
      this.#handlers.onConnectionState('connected');
      this.#startTickLoop();
    }, 1500);
    this.#timers.add(timer);
  }

  async fetchHistory(
    symbol: string,
    from: number,
    to: number,
    signal?: AbortSignal,
  ): Promise<Bar[]> {
    const fromBucket = Math.floor(from / MIN_MS) * MIN_MS;
    const toBucket = Math.floor(to / MIN_MS) * MIN_MS;
    const bars: Bar[] = [];
    for (let b = fromBucket; b <= toBucket && bars.length < 20_000; b += MIN_MS) {
      if (signal?.aborted) return [];
      bars.push(generateBar(symbol, b));
    }
    return bars;
  }

  destroy(): void {
    this.#destroyed = true;
    this.#subGen++;
    this.#historyAbort?.abort();
    this.#historyAbort = null;
    this.#stopTickLoop();
    this.#clearPendingTimers();
  }

  async #loadHistory(symbol: string, gen: number): Promise<void> {
    this.#historyAbort?.abort();
    const ctrl = new AbortController();
    this.#historyAbort = ctrl;

    const now = Date.now();
    const bars = await this.fetchHistory(symbol, now - SEVEN_DAYS_MIN * MIN_MS, now, ctrl.signal);
    if (this.#destroyed || gen !== this.#subGen || symbol !== this.#symbol || ctrl.signal.aborted) {
      return;
    }
    if (bars.length > 0) {
      this.#lastBarTime = bars[bars.length - 1].time;
    }
    this.#handlers.onHistory(bars);
  }

  #clearPendingTimers(): void {
    for (const id of this.#timers) {
      window.clearTimeout(id);
    }
    this.#timers.clear();
  }

  #startTickLoop(): void {
    this.#stopTickLoop();
    const gen = this.#subGen;
    this.#intervalId = window.setInterval(() => {
      if (this.#destroyed || gen !== this.#subGen) return;
      const now = Date.now();
      const bucket = Math.floor(now / MIN_MS) * MIN_MS;
      if (bucket === this.#droppedMinuteBucket) return;

      this.#seq++;
      const tickSymbol = this.#symbol;
      const tick: Tick = {
        t: now,
        price: priceAt(tickSymbol, now),
        size: Number((0.1 + Math.random() * 2.5).toFixed(4)),
        id: `sim-${this.#seq}`,
        symbol: tickSymbol,
      };
      this.#lastBarTime = Math.max(this.#lastBarTime, bucket);

      const deliver = () => {
        if (!this.#destroyed && gen === this.#subGen && tick.symbol === this.#symbol) {
          this.#handlers.onTick(tick);
        }
      };

      if (Math.random() * 100 < this.#chaos.outOfOrderPct) {
        const delay = 2000 + Math.random() * 88_000;
        const id = window.setTimeout(() => {
          this.#timers.delete(id);
          deliver();
        }, delay);
        this.#timers.add(id);
      } else {
        deliver();
      }

      if (Math.random() * 100 < this.#chaos.duplicatePct) {
        const id = window.setTimeout(() => {
          this.#timers.delete(id);
          deliver();
        }, 150 + Math.random() * 450);
        this.#timers.add(id);
      }
    }, 1000);
  }

  #stopTickLoop(): void {
    if (this.#intervalId !== null) {
      window.clearInterval(this.#intervalId);
      this.#intervalId = null;
    }
  }
}
