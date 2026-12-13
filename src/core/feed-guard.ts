// Feed guard: dedupe ring, out-of-order merge rules, gap tracking, and feed health stats.

import { Emitter, type Listener, type Unsubscribe } from './emitter';
import { SeriesStore } from './series-store';
import {
  Provenance,
  type Bar,
  type FeedGuardEvents,
  type FeedStats,
  type Gap,
  type Tick,
} from './types';

const DEFAULT_BASE_INTERVAL = 60_000;
const DEFAULT_DEDUPE_RING_SIZE = 4096;

export interface FeedGuardOptions {
  baseInterval?: number;
  dedupeRingSize?: number;
  symbol?: string;
}

export interface MutationRange {
  fromTime: number;
  toTime: number;
}

export class FeedGuard {
  #store: SeriesStore;
  #baseInterval: number;
  #dedupeRingSize: number;
  #symbol?: string;
  #dedupeSet = new Set<string>();
  #dedupeRing: string[] = [];
  #dedupeHead = 0;

  #gaps: Gap[] = [];
  #emitter = new Emitter<FeedGuardEvents>();

  #stats: FeedStats = {
    received: 0,
    duplicates: 0,
    late: 0,
    invalid: 0,
    tooOld: 0,
    wrongSymbol: 0,
    gapsOpened: 0,
    gapsFilled: 0,
    backfilledBars: 0,
  };

  constructor(store: SeriesStore, options: FeedGuardOptions = {}) {
    this.#store = store;
    this.#baseInterval = options.baseInterval ?? DEFAULT_BASE_INTERVAL;
    this.#dedupeRingSize = Math.max(1, options.dedupeRingSize ?? DEFAULT_DEDUPE_RING_SIZE);
    this.#symbol = options.symbol;
  }

  setSymbol(symbol: string): void {
    this.#symbol = symbol;
  }

  reset(symbol?: string): void {
    if (symbol !== undefined) {
      this.#symbol = symbol;
    }
    this.#store.clear();
    this.#gaps = [];
    this.#dedupeSet.clear();
    this.#dedupeRing = [];
    this.#dedupeHead = 0;
    this.#stats = {
      received: 0,
      duplicates: 0,
      late: 0,
      invalid: 0,
      tooOld: 0,
      wrongSymbol: 0,
      gapsOpened: 0,
      gapsFilled: 0,
      backfilledBars: 0,
    };
    this.#emitStats();
  }

  get baseInterval(): number {
    return this.#baseInterval;
  }

  on<K extends keyof FeedGuardEvents>(event: K, cb: Listener<FeedGuardEvents[K]>): Unsubscribe {
    return this.#emitter.on(event, cb);
  }

  clearListeners(): void {
    this.#emitter.clear();
  }

  listenerCount<K extends keyof FeedGuardEvents>(event?: K): number {
    return this.#emitter.listenerCount(event);
  }

  getStats(): FeedStats {
    return { ...this.#stats };
  }

  getGaps(): Gap[] {
    return this.#gaps.map((g) => ({ from: g.from, to: g.to }));
  }

  pushTick(tick: Tick): MutationRange | null {
    this.#stats.received++;

    if (tick.symbol !== undefined && this.#symbol !== undefined && tick.symbol !== this.#symbol) {
      this.#stats.wrongSymbol++;
      this.#emitStats();
      return null;
    }

    if (!isValidTick(tick)) {
      this.#stats.invalid++;
      this.#emitStats();
      return null;
    }

    const key = tick.id !== undefined ? tick.id : `${tick.t}|${tick.price}|${tick.size}`;
    if (this.#isDuplicate(key)) {
      this.#stats.duplicates++;
      this.#emitStats();
      return null;
    }

    const I = this.#baseInterval;
    const b = Math.floor(tick.t / I) * I;
    const len = this.#store.length;

    if (len === 0) {
      this.#store.append(
        b,
        tick.price,
        tick.price,
        tick.price,
        tick.price,
        tick.size,
        tick.t,
        tick.t,
        Provenance.LIVE,
      );
      this.#emitStats();
      return { fromTime: b, toTime: b };
    }

    const oldest = this.#store.timeAt(0);
    const last = this.#store.timeAt(len - 1);

    if (b < oldest) {
      this.#stats.tooOld++;
      this.#emitStats();
      return null;
    }

    if (b > last) {
      this.#store.append(
        b,
        tick.price,
        tick.price,
        tick.price,
        tick.price,
        tick.size,
        tick.t,
        tick.t,
        Provenance.LIVE,
      );
      this.#pruneOldGaps();
      if (b - last > I) {
        const gapFrom = last + I;
        const gapTo = b - I;
        this.#registerGap(gapFrom, gapTo);
        this.#stats.gapsOpened++;
        this.#emitter.emit('gap', { from: gapFrom, to: gapTo });
      }
      this.#emitStats();
      return { fromTime: b, toTime: b };
    }

    // oldest <= b <= last
    const idx = this.#store.indexOf(b);
    if (idx >= 0) {
      let open = this.#store.openAt(idx);
      const high = Math.max(this.#store.highAt(idx), tick.price);
      const low = Math.min(this.#store.lowAt(idx), tick.price);
      let close = this.#store.closeAt(idx);
      const volume = this.#store.volumeAt(idx) + tick.size;
      let firstTickT = this.#store.firstTickTAt(idx);
      let lastTickT = this.#store.lastTickTAt(idx);
      let flags = this.#store.flagsAt(idx);

      if (tick.t >= lastTickT) {
        close = tick.price;
        lastTickT = tick.t;
      }
      if (tick.t < firstTickT) {
        open = tick.price;
        firstTickT = tick.t;
      }

      const isLate = b < last;
      let lateCount = this.#store.lateCountAt(idx);
      if (isLate) {
        flags |= Provenance.REVISED;
        lateCount++;
        this.#stats.late++;
      }

      this.#store.updateAt(
        idx,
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

      if (isLate) {
        this.#emitter.emit('revised', { time: b, bar: this.#store.getBar(idx) });
      }
      this.#emitStats();
      return { fromTime: b, toTime: b };
    }

    // Inside a gap (b < last and no bar at b)
    const ins = -idx - 1;
    this.#store.insertAt(
      ins,
      b,
      tick.price,
      tick.price,
      tick.price,
      tick.price,
      tick.size,
      tick.t,
      tick.t,
      Provenance.LIVE | Provenance.REVISED,
      Number.NaN,
      1,
    );
    this.#pruneOldGaps();
    this.#fillGapBucket(b);
    this.#stats.late++;
    this.#emitter.emit('revised', { time: b, bar: this.#store.getBar(ins) });
    this.#emitStats();
    return { fromTime: b, toTime: b };
  }

  pushBar(bar: Bar): MutationRange | null {
    this.#stats.received++;

    if (bar.symbol !== undefined && this.#symbol !== undefined && bar.symbol !== this.#symbol) {
      this.#stats.wrongSymbol++;
      this.#emitStats();
      return null;
    }

    if (!isValidBar(bar)) {
      this.#stats.invalid++;
      this.#emitStats();
      return null;
    }

    const I = this.#baseInterval;
    const b = Math.floor(bar.time / I) * I;
    const len = this.#store.length;

    if (len === 0) {
      this.#store.append(
        b,
        bar.open,
        bar.high,
        bar.low,
        bar.close,
        bar.volume,
        b,
        b,
        Provenance.LIVE,
        bar.version ?? Number.NaN,
      );
      this.#emitStats();
      return { fromTime: b, toTime: b };
    }

    const oldest = this.#store.timeAt(0);
    const last = this.#store.timeAt(len - 1);

    if (b < oldest) {
      this.#stats.tooOld++;
      this.#emitStats();
      return null;
    }

    if (b > last) {
      this.#store.append(
        b,
        bar.open,
        bar.high,
        bar.low,
        bar.close,
        bar.volume,
        b,
        b,
        Provenance.LIVE,
        bar.version ?? Number.NaN,
      );
      this.#pruneOldGaps();
      if (b - last > I) {
        const gapFrom = last + I;
        const gapTo = b - I;
        this.#registerGap(gapFrom, gapTo);
        this.#stats.gapsOpened++;
        this.#emitter.emit('gap', { from: gapFrom, to: gapTo });
      }
      this.#emitStats();
      return { fromTime: b, toTime: b };
    }

    const idx = this.#store.indexOf(b);
    if (idx >= 0) {
      const storedVersion = this.#store.versionAt(idx);
      if (
        bar.version !== undefined &&
        !Number.isNaN(storedVersion) &&
        bar.version < storedVersion
      ) {
        this.#emitStats();
        return null;
      }

      const isLate = b < last;
      let flags = Provenance.LIVE;
      let lateCount = this.#store.lateCountAt(idx);
      if (isLate) {
        flags |= Provenance.REVISED;
        lateCount++;
        this.#stats.late++;
      }

      this.#store.updateAt(
        idx,
        bar.open,
        bar.high,
        bar.low,
        bar.close,
        bar.volume,
        b,
        b,
        flags,
        bar.version,
        lateCount,
      );

      if (isLate) {
        this.#emitter.emit('revised', { time: b, bar: this.#store.getBar(idx) });
      }
      this.#emitStats();
      return { fromTime: b, toTime: b };
    }

    // Inside a gap
    const ins = -idx - 1;
    this.#store.insertAt(
      ins,
      b,
      bar.open,
      bar.high,
      bar.low,
      bar.close,
      bar.volume,
      b,
      b,
      Provenance.LIVE | Provenance.REVISED,
      bar.version ?? Number.NaN,
      1,
    );
    this.#pruneOldGaps();
    this.#fillGapBucket(b);
    this.#stats.late++;
    this.#emitter.emit('revised', { time: b, bar: this.#store.getBar(ins) });
    this.#emitStats();
    return { fromTime: b, toTime: b };
  }

  setHistory(bars: Bar[]): void {
    const I = this.#baseInterval;
    const normalized = normalizeAndSortBars(bars, I);

    this.#store.clear();
    this.#gaps = [];
    this.#dedupeSet.clear();
    this.#dedupeRing = [];
    this.#dedupeHead = 0;
    this.#stats = {
      received: 0,
      duplicates: 0,
      late: 0,
      invalid: 0,
      tooOld: 0,
      wrongSymbol: 0,
      gapsOpened: 0,
      gapsFilled: 0,
      backfilledBars: 0,
    };

    for (let i = 0; i < normalized.length; i++) {
      const bar = normalized[i];
      this.#store.append(
        bar.time,
        bar.open,
        bar.high,
        bar.low,
        bar.close,
        bar.volume,
        bar.time,
        bar.time,
        Provenance.HISTORY,
        bar.version ?? Number.NaN,
      );
    }

    // Recompute gaps across retained bars
    for (let i = 1; i < this.#store.length; i++) {
      const prev = this.#store.timeAt(i - 1);
      const curr = this.#store.timeAt(i);
      if (curr - prev > I) {
        this.#gaps.push({ from: prev + I, to: curr - I });
      }
    }

    this.#emitStats();
  }

  mergeHistory(bars: Bar[]): MutationRange | null {
    const I = this.#baseInterval;
    const normalized = normalizeAndSortBars(bars, I);
    if (normalized.length === 0) return null;

    if (this.#store.length === 0) {
      let minT = normalized[0].time;
      let maxT = normalized[normalized.length - 1].time;
      for (let i = 0; i < normalized.length; i++) {
        const bar = normalized[i];
        this.#store.append(
          bar.time,
          bar.open,
          bar.high,
          bar.low,
          bar.close,
          bar.volume,
          bar.time,
          bar.time,
          Provenance.BACKFILLED,
          bar.version ?? Number.NaN,
        );
      }
      for (let i = 1; i < this.#store.length; i++) {
        const prev = this.#store.timeAt(i - 1);
        const curr = this.#store.timeAt(i);
        if (curr - prev > I) {
          this.#gaps.push({ from: prev + I, to: curr - I });
        }
      }
      if (this.#store.length > 0) {
        minT = Math.max(minT, this.#store.timeAt(0));
        maxT = this.#store.timeAt(this.#store.length - 1);
      }
      const count = normalized.length;
      this.#stats.backfilledBars += count;
      this.#emitter.emit('backfilled', { from: minT, to: maxT, count });
      this.#emitStats();
      return { fromTime: minT, toTime: maxT };
    }

    const liveBucket = this.#store.timeAt(this.#store.length - 1);
    let appliedCount = 0;
    let minApplied = Infinity;
    let maxApplied = -Infinity;

    for (let i = 0; i < normalized.length; i++) {
      const bar = normalized[i];
      const b = bar.time;
      const oldest = this.#store.timeAt(0);

      if (b < oldest && this.#store.length >= this.#store.maxBars) {
        this.#stats.tooOld++;
        continue;
      }

      const idx = this.#store.indexOf(b);

      if (b === liveBucket && idx >= 0) {
        // Exception: for the current live bucket, merge (h=max, l=min, keep newer close)
        const existingOpen = this.#store.openAt(idx);
        const existingHigh = this.#store.highAt(idx);
        const existingLow = this.#store.lowAt(idx);
        const existingClose = this.#store.closeAt(idx);
        const existingVol = this.#store.volumeAt(idx);
        const existingFirstT = this.#store.firstTickTAt(idx);
        const existingLastT = this.#store.lastTickTAt(idx);
        const existingFlags = this.#store.flagsAt(idx);

        const high = Math.max(existingHigh, bar.high);
        const low = Math.min(existingLow, bar.low);
        const isExistingLive = (existingFlags & Provenance.LIVE) !== 0;
        const close = isExistingLive ? existingClose : bar.close;
        const volume = Math.max(existingVol, bar.volume);
        const flags = existingFlags | Provenance.BACKFILLED;

        this.#store.updateAt(
          idx,
          existingOpen,
          high,
          low,
          close,
          volume,
          existingFirstT,
          existingLastT,
          flags,
          bar.version,
        );
      } else if (idx >= 0) {
        // Authoritative replacement for closed bars
        this.#store.updateAt(
          idx,
          bar.open,
          bar.high,
          bar.low,
          bar.close,
          bar.volume,
          b,
          b,
          Provenance.BACKFILLED,
          bar.version,
          0,
        );
      } else {
        const ins = -idx - 1;
        const prevLast = this.#store.timeAt(this.#store.length - 1);
        this.#store.insertAt(
          ins,
          b,
          bar.open,
          bar.high,
          bar.low,
          bar.close,
          bar.volume,
          b,
          b,
          Provenance.BACKFILLED,
          bar.version ?? Number.NaN,
        );
        if (b > prevLast && b - prevLast > I) {
          this.#registerGap(prevLast + I, b - I);
        }
      }

      this.#fillGapBucket(b);
      appliedCount++;
      if (b < minApplied) minApplied = b;
      if (b > maxApplied) maxApplied = b;
    }

    this.#pruneOldGaps();

    if (appliedCount === 0) {
      this.#emitStats();
      return null;
    }

    this.#stats.backfilledBars += appliedCount;
    this.#emitter.emit('backfilled', { from: minApplied, to: maxApplied, count: appliedCount });
    this.#emitStats();
    return { fromTime: minApplied, toTime: maxApplied };
  }

  #isDuplicate(key: string): boolean {
    if (this.#dedupeSet.has(key)) return true;

    if (this.#dedupeRing.length < this.#dedupeRingSize) {
      this.#dedupeRing.push(key);
    } else {
      const evicted = this.#dedupeRing[this.#dedupeHead];
      this.#dedupeSet.delete(evicted);
      this.#dedupeRing[this.#dedupeHead] = key;
      this.#dedupeHead = (this.#dedupeHead + 1) % this.#dedupeRingSize;
    }
    this.#dedupeSet.add(key);
    return false;
  }

  #registerGap(from: number, to: number): void {
    if (from > to) return;
    // Insert keeping #gaps sorted and non-overlapping
    const next: Gap[] = [];
    let mergedFrom = from;
    let mergedTo = to;
    let inserted = false;

    for (let i = 0; i < this.#gaps.length; i++) {
      const g = this.#gaps[i];
      if (g.to + this.#baseInterval < mergedFrom) {
        next.push(g);
      } else if (mergedTo + this.#baseInterval < g.from) {
        if (!inserted) {
          next.push({ from: mergedFrom, to: mergedTo });
          inserted = true;
        }
        next.push(g);
      } else {
        mergedFrom = Math.min(mergedFrom, g.from);
        mergedTo = Math.max(mergedTo, g.to);
      }
    }
    if (!inserted) {
      next.push({ from: mergedFrom, to: mergedTo });
    }
    this.#gaps = next;
  }

  #fillGapBucket(b: number): void {
    const I = this.#baseInterval;
    for (let i = 0; i < this.#gaps.length; i++) {
      const g = this.#gaps[i];
      if (b < g.from) break;
      if (b > g.to) continue;

      if (g.from === b && g.to === b) {
        this.#gaps.splice(i, 1);
        this.#stats.gapsFilled++;
      } else if (g.from === b) {
        g.from = b + I;
      } else if (g.to === b) {
        g.to = b - I;
      } else {
        const right: Gap = { from: b + I, to: g.to };
        g.to = b - I;
        this.#gaps.splice(i + 1, 0, right);
      }
      break;
    }
  }

  #pruneOldGaps(): void {
    if (this.#store.length === 0 || this.#gaps.length === 0) return;
    const oldest = this.#store.timeAt(0);
    let i = 0;
    while (i < this.#gaps.length && this.#gaps[i].to < oldest) {
      i++;
    }
    if (i > 0) {
      this.#gaps.splice(0, i);
    }
    if (this.#gaps.length > 0 && this.#gaps[0].from < oldest) {
      this.#gaps[0].from = oldest;
    }
  }

  #emitStats(): void {
    this.#emitter.emit('stats', this.getStats());
  }
}

function isValidTick(tick: Tick): boolean {
  return (
    Number.isFinite(tick.t) &&
    Number.isFinite(tick.price) &&
    tick.price > 0 &&
    Number.isFinite(tick.size) &&
    tick.size >= 0
  );
}

function isValidBar(bar: Bar): boolean {
  return (
    Number.isFinite(bar.time) &&
    Number.isFinite(bar.open) &&
    bar.open > 0 &&
    Number.isFinite(bar.high) &&
    bar.high > 0 &&
    Number.isFinite(bar.low) &&
    bar.low > 0 &&
    Number.isFinite(bar.close) &&
    bar.close > 0 &&
    bar.high >= bar.low &&
    Number.isFinite(bar.volume) &&
    bar.volume >= 0
  );
}

function normalizeAndSortBars(bars: Bar[], interval: number): Bar[] {
  const map = new Map<number, Bar>();
  for (let i = 0; i < bars.length; i++) {
    const raw = bars[i];
    if (!isValidBar(raw)) continue;
    const t = Math.floor(raw.time / interval) * interval;
    map.set(t, {
      time: t,
      open: raw.open,
      high: raw.high,
      low: raw.low,
      close: raw.close,
      volume: raw.volume,
      version: raw.version,
    });
  }
  const result = Array.from(map.values());
  result.sort((a, b) => a.time - b.time);
  return result;
}
