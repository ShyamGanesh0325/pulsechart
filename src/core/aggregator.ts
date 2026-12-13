// Incremental tick-to-base-bar and base-to-timeframe OHLCV aggregator.

import { SeriesStore } from './series-store';
import { parseTimeframe } from './types';

interface TimeframeCache {
  tf: string;
  intervalMs: number;
  store: SeriesStore;
}

export class Aggregator {
  #baseStore: SeriesStore;
  #baseInterval: number;
  #caches = new Map<string, TimeframeCache>();

  constructor(
    baseStore: SeriesStore,
    baseInterval = 60_000,
    timeframes: string[] = ['1m', '5m', '15m', '1h', '4h'],
  ) {
    this.#baseStore = baseStore;
    this.#baseInterval = baseInterval;

    for (let i = 0; i < timeframes.length; i++) {
      this.ensureTimeframe(timeframes[i]);
    }
  }

  get baseInterval(): number {
    return this.#baseInterval;
  }

  ensureTimeframe(tf: string): SeriesStore {
    const existing = this.#caches.get(tf);
    if (existing) return existing.store;

    const intervalMs = parseTimeframe(tf);
    const cache: TimeframeCache = {
      tf,
      intervalMs,
      store: new SeriesStore(this.#baseStore.maxBars),
    };
    this.#caches.set(tf, cache);
    this.#rebuildCache(cache);
    return cache.store;
  }

  getStore(tf: string): SeriesStore {
    return this.ensureTimeframe(tf);
  }

  /** Full O(N) resample of all cached timeframes from baseStore. */
  rebuildAll(): void {
    for (const cache of this.#caches.values()) {
      this.#rebuildCache(cache);
    }
  }

  /**
   * Incrementally recompute only the TF buckets overlapping [fromTime, toTime].
   * On a live update, only the last affected TF bucket is recomputed.
   */
  onBaseUpdate(fromTime: number, toTime = fromTime): void {
    const baseLen = this.#baseStore.length;
    for (const cache of this.#caches.values()) {
      if (baseLen === 0) {
        cache.store.clear();
        continue;
      }

      const tfMs = cache.intervalMs;
      const oldestBase = this.#baseStore.timeAt(0);
      const oldestTfBucket = Math.floor(oldestBase / tfMs) * tfMs;

      // Trim TF buckets evicted by base retention
      this.#trimOldBuckets(cache.store, oldestTfBucket);

      let fromBucket = Math.floor(fromTime / tfMs) * tfMs;
      const toBucket = Math.floor(toTime / tfMs) * tfMs;

      // Also refresh oldestTfBucket if retention dropped leading base bars inside it
      if (cache.store.length > 0 && cache.store.timeAt(0) === oldestTfBucket && fromBucket > oldestTfBucket) {
        this.#recomputeRange(cache, oldestTfBucket, oldestTfBucket);
      }

      if (fromBucket < oldestTfBucket) {
        fromBucket = oldestTfBucket;
      }
      if (fromBucket > toBucket) continue;

      this.#recomputeRange(cache, fromBucket, toBucket);
    }
  }

  /** A TF bucket is a gap only if all its base slots are gaps (no base bars in [B, B + TF)). */
  isGapBucket(tf: string, bucketTime: number): boolean {
    const store = this.getStore(tf);
    if (store.length === 0) return false;
    const first = store.timeAt(0);
    const last = store.timeAt(store.length - 1);
    if (bucketTime < first || bucketTime > last) return false;
    return store.indexOf(bucketTime) < 0;
  }

  #rebuildCache(cache: TimeframeCache): void {
    const tfStore = cache.store;
    tfStore.clear();

    const len = this.#baseStore.length;
    if (len === 0) return;

    const tfMs = cache.intervalMs;
    let currentBucket = Math.floor(this.#baseStore.timeAt(0) / tfMs) * tfMs;
    let open = this.#baseStore.openAt(0);
    let high = this.#baseStore.highAt(0);
    let low = this.#baseStore.lowAt(0);
    let close = this.#baseStore.closeAt(0);
    let volume = this.#baseStore.volumeAt(0);
    let firstTickT = this.#baseStore.firstTickTAt(0);
    let lastTickT = this.#baseStore.lastTickTAt(0);
    let flags = this.#baseStore.flagsAt(0);
    let lateCount = this.#baseStore.lateCountAt(0);

    for (let i = 1; i < len; i++) {
      const t = this.#baseStore.timeAt(i);
      const bucket = Math.floor(t / tfMs) * tfMs;

      if (bucket === currentBucket) {
        const h = this.#baseStore.highAt(i);
        const l = this.#baseStore.lowAt(i);
        if (h > high) high = h;
        if (l < low) low = l;
        close = this.#baseStore.closeAt(i);
        volume += this.#baseStore.volumeAt(i);
        lastTickT = this.#baseStore.lastTickTAt(i);
        flags |= this.#baseStore.flagsAt(i);
        lateCount += this.#baseStore.lateCountAt(i);
      } else {
        tfStore.append(
          currentBucket,
          open,
          high,
          low,
          close,
          volume,
          firstTickT,
          lastTickT,
          flags,
          Number.NaN,
          lateCount,
        );
        currentBucket = bucket;
        open = this.#baseStore.openAt(i);
        high = this.#baseStore.highAt(i);
        low = this.#baseStore.lowAt(i);
        close = this.#baseStore.closeAt(i);
        volume = this.#baseStore.volumeAt(i);
        firstTickT = this.#baseStore.firstTickTAt(i);
        lastTickT = this.#baseStore.lastTickTAt(i);
        flags = this.#baseStore.flagsAt(i);
        lateCount = this.#baseStore.lateCountAt(i);
      }
    }

    tfStore.append(
      currentBucket,
      open,
      high,
      low,
      close,
      volume,
      firstTickT,
      lastTickT,
      flags,
      Number.NaN,
      lateCount,
    );
  }

  #recomputeRange(cache: TimeframeCache, fromBucket: number, toBucket: number): void {
    const tfMs = cache.intervalMs;
    const tfStore = cache.store;
    const baseLen = this.#baseStore.length;

    const startIdxRaw = this.#baseStore.indexOf(fromBucket);
    const startIdx = startIdxRaw >= 0 ? startIdxRaw : -startIdxRaw - 1;
    if (startIdx >= baseLen) return;

    const rangeEnd = toBucket + tfMs;
    let i = startIdx;

    while (i < baseLen) {
      const t0 = this.#baseStore.timeAt(i);
      if (t0 >= rangeEnd) break;

      const bucket = Math.floor(t0 / tfMs) * tfMs;
      const open = this.#baseStore.openAt(i);
      let high = this.#baseStore.highAt(i);
      let low = this.#baseStore.lowAt(i);
      let close = this.#baseStore.closeAt(i);
      let volume = this.#baseStore.volumeAt(i);
      const firstTickT = this.#baseStore.firstTickTAt(i);
      let lastTickT = this.#baseStore.lastTickTAt(i);
      let flags = this.#baseStore.flagsAt(i);
      let lateCount = this.#baseStore.lateCountAt(i);
      i++;

      while (i < baseLen) {
        const ti = this.#baseStore.timeAt(i);
        if (Math.floor(ti / tfMs) * tfMs !== bucket) break;
        const h = this.#baseStore.highAt(i);
        const l = this.#baseStore.lowAt(i);
        if (h > high) high = h;
        if (l < low) low = l;
        close = this.#baseStore.closeAt(i);
        volume += this.#baseStore.volumeAt(i);
        lastTickT = this.#baseStore.lastTickTAt(i);
        flags |= this.#baseStore.flagsAt(i);
        lateCount += this.#baseStore.lateCountAt(i);
        i++;
      }

      const tfIdx = tfStore.indexOf(bucket);
      if (tfIdx >= 0) {
        tfStore.updateAt(
          tfIdx,
          open,
          high,
          low,
          close,
          volume,
          firstTickT,
          lastTickT,
          flags,
          undefined,
          lateCount,
        );
      } else {
        tfStore.insertAt(
          -tfIdx - 1,
          bucket,
          open,
          high,
          low,
          close,
          volume,
          firstTickT,
          lastTickT,
          flags,
          Number.NaN,
          lateCount,
        );
      }
    }
  }

  #trimOldBuckets(tfStore: SeriesStore, oldestTfBucket: number): void {
    let drop = 0;
    while (drop < tfStore.length && tfStore.timeAt(drop) < oldestTfBucket) {
      drop++;
    }
    if (drop > 0) {
      tfStore.dropOldest(drop);
    }
  }
}
