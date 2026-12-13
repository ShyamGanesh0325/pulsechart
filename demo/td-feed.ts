// Twelve Data WebSocket & REST proxy client implementing FeedClient.

import type { Bar } from '../src/index';
import type { ChaosConfig, FeedClient, FeedHandlers } from './ws-feed';
import { WsFeed } from './ws-feed';

const MIN_MS = 60_000;
const SYMBOL_COOLDOWN_MS = 8_000;

export class TdFeed implements FeedClient {
  #inner: WsFeed;
  #lastFetchAt = new Map<string, number>();

  constructor(
    handlers: FeedHandlers,
    wsUrl = 'ws://localhost:8787/td/ws',
    httpBase = 'http://localhost:8787',
  ) {
    this.#inner = new WsFeed(handlers, wsUrl, httpBase);
    // Override fetchHistory to route through /td/history and respect 8s per-symbol cooldown
    const origFetch = this.#inner.fetchHistory.bind(this.#inner);
    this.#inner.fetchHistory = async (
      symbol: string,
      from: number,
      to: number,
      signal?: AbortSignal,
    ): Promise<Bar[]> => {
      const now = Date.now();
      const prev = this.#lastFetchAt.get(symbol) ?? 0;
      if (now - prev < SYMBOL_COOLDOWN_MS) {
        return [];
      }
      this.#lastFetchAt.set(symbol, now);
      const url = `${httpBase}/td/history?symbol=${encodeURIComponent(symbol)}&from=${from}&to=${to}`;
      const res = await fetch(url, { signal });
      if (!res.ok) {
        return [];
      }
      const data = (await res.json()) as { bars: Bar[] };
      return data.bars ?? [];
    };
    void origFetch;
    void MIN_MS;
  }

  start(symbol: string): void {
    this.#inner.start(symbol);
  }

  setSymbol(symbol: string): Promise<void> {
    return this.#inner.setSymbol(symbol);
  }

  setChaos(_chaos: ChaosConfig): void {
    // No-op for Twelve Data live source
  }

  dropMinute(): void {
    // No-op for Twelve Data live source
  }

  killConnection(): void {
    // No-op for Twelve Data live source
  }

  fetchHistory(
    symbol: string,
    from: number,
    to: number,
    signal?: AbortSignal,
  ): Promise<Bar[]> {
    return this.#inner.fetchHistory(symbol, from, to, signal);
  }

  destroy(): void {
    this.#inner.destroy();
  }
}
