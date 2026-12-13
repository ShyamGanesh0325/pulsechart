// In-browser simulated tick and chaos feed for static demo usage without a server.

import type { Bar, ChartApi, ConnectionState } from '../src/index';

export interface ChaosConfig {
  duplicatePct: number;
  outOfOrderPct: number;
}

export interface FeedClient {
  readonly mode: 'ws' | 'simulated';
  start(): void;
  setSymbol(symbol: string): void;
  setChaos(chaos: Partial<ChaosConfig>): void;
  dropMinute(): void;
  killConnection(): void;
  destroy(): void;
  onStatusChange?(cb: (mode: 'ws' | 'simulated', state: ConnectionState) => void): void;
}

const MIN = 60_000;

const SYMBOLS: Record<string, { basePrice: number; step: number }> = {
  'BTC-USD': { basePrice: 42_500, step: 35 },
  'ETH-USD': { basePrice: 2_350, step: 3.2 },
};

function seededRand(symbol: string, bucketIdx: number, salt = 0): number {
  let h = 2166136261 ^ salt;
  for (let i = 0; i < symbol.length; i++) {
    h ^= symbol.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  h ^= bucketIdx & 0xffffffff;
  h = Math.imul(h, 16777619);
  h ^= (bucketIdx / 0x100000000) | 0;
  h = Math.imul(h, 16777619);
  return ((h >>> 0) % 1_000_000) / 1_000_000;
}

function generateBar(symbol: string, bucketTime: number): Bar {
  const cfg = SYMBOLS[symbol] ?? SYMBOLS['BTC-USD'];
  const idx = Math.floor(bucketTime / MIN);
  const drift =
    Math.sin(idx * 0.03) * cfg.step * 8 +
    Math.cos(idx * 0.007) * cfg.step * 14;
  const r1 = seededRand(symbol, idx, 1) - 0.5;
  const r2 = seededRand(symbol, idx, 2) - 0.5;
  const r3 = seededRand(symbol, idx, 3);
  const r4 = seededRand(symbol, idx, 4);

  const open = Math.max(1, cfg.basePrice + drift + r1 * cfg.step);
  const close = Math.max(1, cfg.basePrice + drift + r2 * cfg.step);
  const high = Math.max(open, close) + r3 * cfg.step * 0.8;
  const low = Math.max(0.5, Math.min(open, close) - r4 * cfg.step * 0.8);
  const volume = 5 + seededRand(symbol, idx, 5) * 45;

  return {
    time: bucketTime,
    open: Number(open.toFixed(2)),
    high: Number(high.toFixed(2)),
    low: Number(low.toFixed(2)),
    close: Number(close.toFixed(2)),
    volume: Number(volume.toFixed(2)),
  };
}

export function generateSimulatedHistory(symbol: string, fromMs: number, toMs: number): Bar[] {
  const start = Math.floor(fromMs / MIN) * MIN;
  const end = Math.floor(toMs / MIN) * MIN;
  const bars: Bar[] = [];
  for (let t = start; t <= end; t += MIN) {
    bars.push(generateBar(symbol, t));
  }
  return bars;
}

export class SimulatedFeed implements FeedClient {
  readonly mode = 'simulated' as const;

  #chart: ChartApi;
  #symbol: string;
  #duplicatePct = 0;
  #outOfOrderPct = 0;
  #dropUntilBucket = -1;
  #lastBarTime = 0;
  #disconnected = false;
  #destroyed = false;
  #seq = 0;

  #tickTimer: number | null = null;
  #pendingTimers = new Set<number>();
  #statusCb?: (mode: 'ws' | 'simulated', state: ConnectionState) => void;

  constructor(chart: ChartApi, symbol = 'BTC-USD') {
    this.#chart = chart;
    this.#symbol = symbol;
  }

  onStatusChange(cb: (mode: 'ws' | 'simulated', state: ConnectionState) => void): void {
    this.#statusCb = cb;
  }

  start(): void {
    if (this.#destroyed) return;
    this.#loadInitialHistory();
    this.#chart.setConnectionState('connected');
    this.#statusCb?.('simulated', 'connected');

    if (this.#tickTimer === null) {
      this.#tickTimer = window.setInterval(() => this.#onTickInterval(), 1000);
    }
  }

  setSymbol(symbol: string): void {
    this.#symbol = symbol;
    this.#chart.setSeries({ symbol });
    this.#loadInitialHistory();
  }

  setChaos(chaos: Partial<ChaosConfig>): void {
    if (chaos.duplicatePct !== undefined) {
      this.#duplicatePct = Math.max(0, Math.min(100, chaos.duplicatePct));
    }
    if (chaos.outOfOrderPct !== undefined) {
      this.#outOfOrderPct = Math.max(0, Math.min(100, chaos.outOfOrderPct));
    }
  }

  dropMinute(): void {
    this.#dropUntilBucket = Math.floor(Date.now() / MIN) * MIN + MIN;
  }

  killConnection(): void {
    if (this.#destroyed || this.#disconnected) return;
    this.#disconnected = true;
    this.#chart.setConnectionState('reconnecting');
    this.#statusCb?.('simulated', 'reconnecting');

    const reconnectDelay = 1200 + Math.random() * 1000;
    const id = window.setTimeout(() => {
      this.#pendingTimers.delete(id);
      if (this.#destroyed) return;
      this.#disconnected = false;
      const now = Date.now();
      const backfill = generateSimulatedHistory(
        this.#symbol,
        this.#lastBarTime || now - 10 * MIN,
        now,
      );
      this.#chart.mergeHistory(backfill);
      if (backfill.length > 0) {
        this.#lastBarTime = backfill[backfill.length - 1].time;
      }
      this.#chart.setConnectionState('connected');
      this.#statusCb?.('simulated', 'connected');
    }, reconnectDelay);
    this.#pendingTimers.add(id);
  }

  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;
    if (this.#tickTimer !== null) {
      window.clearInterval(this.#tickTimer);
      this.#tickTimer = null;
    }
    for (const id of this.#pendingTimers) {
      window.clearTimeout(id);
    }
    this.#pendingTimers.clear();
  }

  #loadInitialHistory(): void {
    const now = Date.now();
    const bars = generateSimulatedHistory(this.#symbol, now - 1999 * MIN, now);
    this.#chart.setSeries({ symbol: this.#symbol });
    this.#chart.setHistory(bars);
    if (bars.length > 0) {
      this.#lastBarTime = bars[bars.length - 1].time;
    }
  }

  #onTickInterval(): void {
    if (this.#destroyed || this.#disconnected) return;
    const now = Date.now();
    const bucket = Math.floor(now / MIN) * MIN;
    if (this.#dropUntilBucket === bucket) return;

    const bar = generateBar(this.#symbol, bucket);
    const jitter = (Math.random() - 0.5) * (bar.high - bar.low);
    const tick = {
      t: now,
      price: Number(Math.max(0.5, bar.close + jitter).toFixed(2)),
      size: Number((0.1 + Math.random() * 2.5).toFixed(3)),
      id: `sim-${this.#symbol}-${++this.#seq}`,
    };

    const deliver = () => {
      if (this.#destroyed || this.#disconnected) return;
      this.#chart.pushTick(tick);
      if (bucket > this.#lastBarTime) {
        this.#lastBarTime = bucket;
      }
    };

    if (Math.random() * 100 < this.#outOfOrderPct) {
      const delayMs = 2_000 + Math.random() * 88_000;
      const id = window.setTimeout(() => {
        this.#pendingTimers.delete(id);
        deliver();
      }, delayMs);
      this.#pendingTimers.add(id);
    } else {
      deliver();
    }

    if (Math.random() * 100 < this.#duplicatePct) {
      const dupId = window.setTimeout(() => {
        this.#pendingTimers.delete(dupId);
        deliver();
      }, 80);
      this.#pendingTimers.add(dupId);
    }
  }
}
