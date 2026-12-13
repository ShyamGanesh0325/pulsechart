// Twelve Data WebSocket & REST proxy client implementing FeedClient.

import type { Bar } from '../src/index';
import type { ChaosConfig, FeedClient, FeedHandlers } from './ws-feed';
import { WsFeed } from './ws-feed';

const MIN_MS = 60_000;
const SYMBOL_COOLDOWN_MS = 8_000;
const INITIAL_WINDOW_BARS = 5000;

export class TdFeed implements FeedClient {
  #inner: WsFeed;
  #lastBackfillAt = new Map<string, number>();

  constructor(
    handlers: FeedHandlers,
    wsUrl = 'ws://localhost:8787/td/ws',
    httpBase = 'http://localhost:8787',
  ) {
    this.#inner = new WsFeed(handlers, wsUrl, httpBase);
    this.#inner.fetchHistory = async (
      symbol: string,
      from: number,
      to: number,
      signal?: AbortSignal,
    ): Promise<Bar[]> => {
      const spanBars = Math.round((to - from) / MIN_MS);
      const isInitialLoad = spanBars >= 1440;

      if (!isInitialLoad) {
        const now = Date.now();
        const prev = this.#lastBackfillAt.get(symbol) ?? 0;
        if (now - prev < SYMBOL_COOLDOWN_MS) {
          return [];
        }
        this.#lastBackfillAt.set(symbol, now);
      }

      const clampedFrom = isInitialLoad ? Math.max(from, to - INITIAL_WINDOW_BARS * MIN_MS) : from;
      const url = `${httpBase}/td/history?symbol=${encodeURIComponent(symbol)}&from=${clampedFrom}&to=${to}`;
      const res = await fetch(url, { signal });
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        console.warn(`[TdFeed] /td/history ${res.status} for ${symbol}:`, errText.slice(0, 200));
        return [];
      }
      const data = (await res.json()) as { bars?: Bar[] };
      return data.bars ?? [];
    };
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
