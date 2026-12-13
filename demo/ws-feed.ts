// WebSocket feed client with exponential backoff reconnect and history backfill.

import type { Bar, ConnectionState, Tick } from '../src/index';

export interface ChaosConfig {
  duplicatePct: number;
  outOfOrderPct: number;
}

export interface FeedHandlers {
  onHistory: (bars: Bar[]) => void;
  onBackfill: (bars: Bar[]) => void;
  onTick: (tick: Tick) => void;
  onConnectionState: (state: ConnectionState) => void;
  onFallback?: () => void;
}

export interface FeedClient {
  start(symbol: string): void;
  setSymbol(symbol: string): void;
  setChaos(chaos: ChaosConfig): void;
  dropMinute(): void;
  killConnection(): void;
  fetchHistory(symbol: string, from: number, to: number): Promise<Bar[]>;
  destroy(): void;
}

const MIN_MS = 60_000;
const BASE_BACKOFF_MS = 500;
const MAX_BACKOFF_MS = 8000;

export class WsFeed implements FeedClient {
  #wsUrl: string;
  #httpBase: string;
  #handlers: FeedHandlers;

  #symbol = 'BTC-USD';
  #chaos: ChaosConfig = { duplicatePct: 0, outOfOrderPct: 0 };
  #ws: WebSocket | null = null;
  #reconnectAttempt = 0;
  #reconnectTimer: number | null = null;
  #everConnected = false;
  #hasLoadedHistory = false;
  #lastBarTime = 0;
  #destroyed = false;

  constructor(
    handlers: FeedHandlers,
    wsUrl = 'ws://localhost:8787',
    httpBase = 'http://localhost:8787',
  ) {
    this.#handlers = handlers;
    this.#wsUrl = wsUrl;
    this.#httpBase = httpBase;
  }

  start(symbol: string): void {
    this.#symbol = symbol;
    this.#connect();
  }

  async setSymbol(symbol: string): Promise<void> {
    this.#symbol = symbol;
    this.#hasLoadedHistory = false;
    this.#lastBarTime = 0;
    if (this.#ws && this.#ws.readyState === WebSocket.OPEN) {
      this.#ws.send(JSON.stringify({ type: 'subscribe', symbol }));
      const now = Date.now();
      const bars = await this.fetchHistory(symbol, now - 1500 * MIN_MS, now);
      if (this.#destroyed) return;
      if (bars.length > 0) this.#lastBarTime = bars[bars.length - 1].time;
      this.#hasLoadedHistory = true;
      this.#handlers.onHistory(bars);
    }
  }

  setChaos(chaos: ChaosConfig): void {
    this.#chaos = { ...chaos };
    if (this.#ws && this.#ws.readyState === WebSocket.OPEN) {
      this.#ws.send(JSON.stringify({ type: 'chaos', ...this.#chaos }));
    }
  }

  dropMinute(): void {
    if (this.#ws && this.#ws.readyState === WebSocket.OPEN) {
      this.#ws.send(JSON.stringify({ type: 'chaos', dropMinute: true }));
    }
  }

  killConnection(): void {
    if (this.#ws && this.#ws.readyState === WebSocket.OPEN) {
      this.#ws.send(JSON.stringify({ type: 'chaos', disconnect: true }));
    }
  }

  async fetchHistory(symbol: string, from: number, to: number): Promise<Bar[]> {
    const url = `${this.#httpBase}/history?symbol=${encodeURIComponent(symbol)}&from=${from}&to=${to}`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as { bars: Bar[] };
    return data.bars;
  }

  destroy(): void {
    this.#destroyed = true;
    if (this.#reconnectTimer !== null) {
      window.clearTimeout(this.#reconnectTimer);
      this.#reconnectTimer = null;
    }
    if (this.#ws) {
      this.#ws.onopen = null;
      this.#ws.onmessage = null;
      this.#ws.onclose = null;
      this.#ws.onerror = null;
      this.#ws.close();
      this.#ws = null;
    }
  }

  #connect(): void {
    if (this.#destroyed) return;
    const ws = new WebSocket(this.#wsUrl);
    this.#ws = ws;

    ws.onopen = async () => {
      if (this.#destroyed) {
        ws.close();
        return;
      }
      this.#everConnected = true;
      this.#reconnectAttempt = 0;

      ws.send(JSON.stringify({ type: 'subscribe', symbol: this.#symbol }));
      ws.send(JSON.stringify({ type: 'chaos', ...this.#chaos }));

      try {
        const now = Date.now();
        if (!this.#hasLoadedHistory) {
          const bars = await this.fetchHistory(this.#symbol, now - 1500 * MIN_MS, now);
          if (this.#destroyed) return;
          if (bars.length > 0) this.#lastBarTime = bars[bars.length - 1].time;
          this.#hasLoadedHistory = true;
          this.#handlers.onHistory(bars);
        } else {
          const from = this.#lastBarTime || now - 5 * MIN_MS;
          const bars = await this.fetchHistory(this.#symbol, from, now);
          if (this.#destroyed) return;
          if (bars.length > 0) {
            this.#lastBarTime = bars[bars.length - 1].time;
            this.#handlers.onBackfill(bars);
          }
        }
        this.#handlers.onConnectionState('connected');
      } catch {
        // Ignore fetch errors during transient disconnect
      }
    };

    ws.onmessage = (evt) => {
      if (this.#destroyed) return;
      try {
        const msg = JSON.parse(String(evt.data)) as {
          type: string;
          symbol?: string;
          tick?: Tick;
        };
        if (msg.type === 'tick' && msg.tick && msg.symbol === this.#symbol) {
          const bucket = Math.floor(msg.tick.t / MIN_MS) * MIN_MS;
          if (bucket > this.#lastBarTime) this.#lastBarTime = bucket;
          this.#handlers.onTick(msg.tick);
        }
      } catch {
        // Ignore malformed message
      }
    };

    ws.onclose = () => {
      if (this.#destroyed) return;
      if (!this.#everConnected) {
        this.destroy();
        this.#handlers.onFallback?.();
        return;
      }
      this.#handlers.onConnectionState('reconnecting');
      this.#scheduleReconnect();
    };

    ws.onerror = () => {
      // onclose handles fallback/reconnect
    };
  }

  #scheduleReconnect(): void {
    if (this.#destroyed || this.#reconnectTimer !== null) return;
    const base = Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * Math.pow(2, this.#reconnectAttempt));
    const jitter = base * (0.75 + Math.random() * 0.5);
    this.#reconnectAttempt++;

    this.#reconnectTimer = window.setTimeout(() => {
      this.#reconnectTimer = null;
      this.#connect();
    }, jitter);
  }
}
