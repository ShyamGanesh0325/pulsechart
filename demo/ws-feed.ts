// WebSocket feed client with exponential backoff reconnect, history backfill, and simulated fallback.

import type { Bar, ChartApi, ConnectionState } from '../src/index';
import { SimulatedFeed, type ChaosConfig, type FeedClient } from './simulated-feed';

const MIN = 60_000;
const INITIAL_BACKOFF_MS = 500;
const MAX_BACKOFF_MS = 8_000;

export class WsFeed implements FeedClient {
  #chart: ChartApi;
  #wsUrl: string;
  #httpUrl: string;
  #symbol: string;

  #ws: WebSocket | null = null;
  #fallback: SimulatedFeed | null = null;
  #chaos: ChaosConfig = { duplicatePct: 0, outOfOrderPct: 0 };

  #hasConnectedOnce = false;
  #reconnectAttempt = 0;
  #reconnectTimer: number | null = null;
  #lastBarTime = 0;
  #destroyed = false;
  #statusCb?: (mode: 'ws' | 'simulated', state: ConnectionState) => void;

  constructor(
    chart: ChartApi,
    symbol = 'BTC-USD',
    wsUrl = 'ws://localhost:8080',
    httpUrl = 'http://localhost:8080',
  ) {
    this.#chart = chart;
    this.#symbol = symbol;
    this.#wsUrl = wsUrl;
    this.#httpUrl = httpUrl;
  }

  get mode(): 'ws' | 'simulated' {
    return this.#fallback ? 'simulated' : 'ws';
  }

  onStatusChange(cb: (mode: 'ws' | 'simulated', state: ConnectionState) => void): void {
    this.#statusCb = cb;
    this.#fallback?.onStatusChange(cb);
  }

  start(): void {
    if (this.#destroyed) return;
    this.#connect();
  }

  setSymbol(symbol: string): void {
    this.#symbol = symbol;
    if (this.#fallback) {
      this.#fallback.setSymbol(symbol);
      return;
    }
    this.#chart.setSeries({ symbol });
    void this.#fetchInitialHistory();
    if (this.#ws && this.#ws.readyState === WebSocket.OPEN) {
      this.#ws.send(JSON.stringify({ type: 'subscribe', symbol }));
    }
  }

  setChaos(chaos: Partial<ChaosConfig>): void {
    if (chaos.duplicatePct !== undefined) this.#chaos.duplicatePct = chaos.duplicatePct;
    if (chaos.outOfOrderPct !== undefined) this.#chaos.outOfOrderPct = chaos.outOfOrderPct;

    if (this.#fallback) {
      this.#fallback.setChaos(chaos);
      return;
    }
    if (this.#ws && this.#ws.readyState === WebSocket.OPEN) {
      this.#ws.send(JSON.stringify({ type: 'chaos', ...this.#chaos }));
    }
  }

  dropMinute(): void {
    if (this.#fallback) {
      this.#fallback.dropMinute();
      return;
    }
    if (this.#ws && this.#ws.readyState === WebSocket.OPEN) {
      this.#ws.send(JSON.stringify({ type: 'chaos', dropMinute: true }));
    }
  }

  killConnection(): void {
    if (this.#fallback) {
      this.#fallback.killConnection();
      return;
    }
    if (this.#ws && this.#ws.readyState === WebSocket.OPEN) {
      this.#ws.send(JSON.stringify({ type: 'chaos', disconnect: true }));
    }
  }

  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;
    if (this.#reconnectTimer !== null) {
      window.clearTimeout(this.#reconnectTimer);
      this.#reconnectTimer = null;
    }
    if (this.#ws) {
      this.#ws.onopen = null;
      this.#ws.onmessage = null;
      this.#ws.onerror = null;
      this.#ws.onclose = null;
      this.#ws.close(1000, 'Client destroyed');
      this.#ws = null;
    }
    if (this.#fallback) {
      this.#fallback.destroy();
      this.#fallback = null;
    }
  }

  #connect(): void {
    if (this.#destroyed) return;

    let ws: WebSocket;
    try {
      ws = new WebSocket(this.#wsUrl);
    } catch {
      this.#activateFallback();
      return;
    }
    this.#ws = ws;

    ws.onopen = async () => {
      if (this.#destroyed) return;
      const isReconnect = this.#hasConnectedOnce;
      this.#hasConnectedOnce = true;
      this.#reconnectAttempt = 0;

      ws.send(JSON.stringify({ type: 'subscribe', symbol: this.#symbol }));
      ws.send(JSON.stringify({ type: 'chaos', ...this.#chaos }));

      if (isReconnect) {
        this.#chart.setConnectionState('reconnecting');
        this.#statusCb?.('ws', 'reconnecting');
        await this.#fetchBackfill();
      } else {
        await this.#fetchInitialHistory();
      }

      if (!this.#destroyed) {
        this.#chart.setConnectionState('connected');
        this.#statusCb?.('ws', 'connected');
      }
    };

    ws.onmessage = (ev) => {
      if (this.#destroyed) return;
      try {
        const msg = JSON.parse(String(ev.data));
        if (msg.type === 'tick' && msg.symbol === this.#symbol) {
          this.#chart.pushTick({
            t: msg.t,
            price: msg.price,
            size: msg.size,
            id: msg.id,
          });
          const bucket = Math.floor(msg.t / MIN) * MIN;
          if (bucket > this.#lastBarTime) {
            this.#lastBarTime = bucket;
          }
        }
      } catch {
        // Ignore malformed message
      }
    };

    ws.onerror = () => {
      // Handled by onclose
    };

    ws.onclose = () => {
      if (this.#destroyed) return;
      this.#ws = null;

      if (!this.#hasConnectedOnce) {
        // Server unreachable on initial connect -> auto-fallback to in-browser simulated feed
        this.#activateFallback();
        return;
      }

      this.#chart.setConnectionState('reconnecting');
      this.#statusCb?.('ws', 'reconnecting');
      this.#scheduleReconnect();
    };
  }

  #scheduleReconnect(): void {
    if (this.#destroyed) return;
    const base = Math.min(MAX_BACKOFF_MS, INITIAL_BACKOFF_MS * Math.pow(2, this.#reconnectAttempt));
    this.#reconnectAttempt++;
    const jitter = base * (0.75 + Math.random() * 0.5);
    this.#reconnectTimer = window.setTimeout(() => {
      this.#reconnectTimer = null;
      this.#connect();
    }, jitter);
  }

  async #fetchInitialHistory(): Promise<void> {
    const now = Date.now();
    const from = now - 1999 * MIN;
    const bars = await this.#fetchHistoryRange(from, now);
    if (this.#destroyed || bars.length === 0) return;
    this.#chart.setSeries({ symbol: this.#symbol });
    this.#chart.setHistory(bars);
    this.#lastBarTime = bars[bars.length - 1].time;
  }

  async #fetchBackfill(): Promise<void> {
    const now = Date.now();
    const from = this.#lastBarTime || now - 15 * MIN;
    const bars = await this.#fetchHistoryRange(from, now);
    if (this.#destroyed || bars.length === 0) return;
    this.#chart.mergeHistory(bars);
    this.#lastBarTime = Math.max(this.#lastBarTime, bars[bars.length - 1].time);
  }

  async #fetchHistoryRange(from: number, to: number): Promise<Bar[]> {
    try {
      const url = `${this.#httpUrl}/history?symbol=${encodeURIComponent(this.#symbol)}&from=${from}&to=${to}`;
      const res = await fetch(url);
      if (!res.ok) return [];
      const data = (await res.json()) as { bars?: Bar[] };
      return Array.isArray(data.bars) ? data.bars : [];
    } catch {
      return [];
    }
  }

  #activateFallback(): void {
    if (this.#destroyed || this.#fallback) return;
    const sim = new SimulatedFeed(this.#chart, this.#symbol);
    sim.setChaos(this.#chaos);
    if (this.#statusCb) {
      sim.onStatusChange(this.#statusCb);
    }
    this.#fallback = sim;
    sim.start();
  }
}
