import { describe, expect, it } from 'vitest';
import { Emitter } from '../src/core/emitter';
import { FeedGuard } from '../src/core/feed-guard';
import { SeriesStore } from '../src/core/series-store';
import { Provenance, parseTimeframe } from '../src/core/types';

const MIN = 60_000;

describe('types & emitter', () => {
  it('parses standard timeframes to milliseconds', () => {
    expect(parseTimeframe('1m')).toBe(60_000);
    expect(parseTimeframe('5m')).toBe(300_000);
    expect(parseTimeframe('15m')).toBe(900_000);
    expect(parseTimeframe('1h')).toBe(3_600_000);
    expect(parseTimeframe('4h')).toBe(14_400_000);
    expect(() => parseTimeframe('bad')).toThrow();
  });

  it('supports on/unsubscribe, clear, and listenerCount', () => {
    const emitter = new Emitter<{ ping: number; pong: string }>();
    const received: number[] = [];
    const unsub = emitter.on('ping', (v) => received.push(v));
    emitter.on('pong', () => {});

    expect(emitter.listenerCount('ping')).toBe(1);
    expect(emitter.listenerCount()).toBe(2);

    emitter.emit('ping', 42);
    expect(received).toEqual([42]);

    unsub();
    expect(emitter.listenerCount('ping')).toBe(0);
    emitter.emit('ping', 99);
    expect(received).toEqual([42]);

    emitter.clear();
    expect(emitter.listenerCount()).toBe(0);
  });
});

describe('SeriesStore retention', () => {
  it('keeps length <= maxBars by dropping oldest 10%', () => {
    const store = new SeriesStore(20, 8);
    for (let i = 0; i < 25; i++) {
      store.append(i * MIN, 100 + i, 105 + i, 95 + i, 102 + i, 10, i * MIN, i * MIN, Provenance.LIVE);
      expect(store.length).toBeLessThanOrEqual(20);
    }
    expect(store.length).toBeLessThanOrEqual(20);
    expect(store.timeAt(store.length - 1)).toBe(24 * MIN);
    // Oldest bars were dropped
    expect(store.timeAt(0)).toBeGreaterThan(0);
  });
});

describe('FeedGuard', () => {
  it('rejects invalid ticks (NaN, price <= 0, size < 0)', () => {
    const store = new SeriesStore();
    const guard = new FeedGuard(store, { baseInterval: MIN });

    expect(guard.pushTick({ t: Number.NaN, price: 100, size: 1 })).toBeNull();
    expect(guard.pushTick({ t: 0, price: 0, size: 1 })).toBeNull();
    expect(guard.pushTick({ t: 0, price: -10, size: 1 })).toBeNull();
    expect(guard.pushTick({ t: 0, price: 100, size: -1 })).toBeNull();
    expect(guard.pushTick({ t: 0, price: Number.POSITIVE_INFINITY, size: 1 })).toBeNull();

    const stats = guard.getStats();
    expect(stats.received).toBe(5);
    expect(stats.invalid).toBe(5);
    expect(store.length).toBe(0);
  });

  it('drops duplicate ticks (same id, and same t|price|size without id)', () => {
    const store = new SeriesStore();
    const guard = new FeedGuard(store, { baseInterval: MIN });

    guard.pushTick({ t: 1000, price: 100, size: 2, id: 'tx-1' });
    guard.pushTick({ t: 1000, price: 100, size: 2, id: 'tx-1' });
    guard.pushTick({ t: 2000, price: 105, size: 3 });
    guard.pushTick({ t: 2000, price: 105, size: 3 });

    const stats = guard.getStats();
    expect(stats.received).toBe(4);
    expect(stats.duplicates).toBe(2);
    expect(store.length).toBe(1);
    expect(store.volumeAt(0)).toBe(5);
    expect(store.closeAt(0)).toBe(105);
  });

  it('updates open when late tick t < firstTickT and updates close when t > lastTickT', () => {
    const store = new SeriesStore();
    const guard = new FeedGuard(store, { baseInterval: MIN });
    const revisedEvents: number[] = [];
    guard.on('revised', (e) => revisedEvents.push(e.time));

    // Bucket 0: initial tick at t=10_000, later tick at t=20_000
    guard.pushTick({ t: 10_000, price: 100, size: 1 });
    guard.pushTick({ t: 20_000, price: 102, size: 1 });
    // Advance to bucket 1 so bucket 0 is now a past bar
    guard.pushTick({ t: MIN + 1000, price: 105, size: 1 });

    // Late tick earlier than firstTickT (t=5_000 < 10_000) -> changes OPEN, not close
    guard.pushTick({ t: 5_000, price: 98, size: 2 });
    let bar0 = store.getBar(0);
    expect(bar0.open).toBe(98);
    expect(bar0.close).toBe(102);
    expect(bar0.low).toBe(98);
    expect(bar0.volume).toBe(4);
    expect(store.flagsAt(0) & Provenance.REVISED).toBe(Provenance.REVISED);

    // Late tick later than lastTickT (t=30_000 > 20_000) -> changes CLOSE, not open
    guard.pushTick({ t: 30_000, price: 107, size: 3 });
    bar0 = store.getBar(0);
    expect(bar0.open).toBe(98);
    expect(bar0.close).toBe(107);
    expect(bar0.high).toBe(107);
    expect(bar0.volume).toBe(7);

    expect(revisedEvents).toEqual([0, 0]);
    expect(guard.getStats().late).toBe(2);
  });

  it('opens a gap of 2 buckets when tick is 3 buckets ahead, splits on late tick, and fills on mergeHistory', () => {
    const store = new SeriesStore();
    const guard = new FeedGuard(store, { baseInterval: MIN });
    const gapEvents: Array<{ from: number; to: number }> = [];
    const backfillEvents: Array<{ from: number; to: number; count: number }> = [];

    guard.on('gap', (g) => gapEvents.push(g));
    guard.on('backfilled', (b) => backfillEvents.push(b));

    // Bucket 0
    guard.pushTick({ t: 0, price: 100, size: 1 });
    // Jump 4 buckets? Wait: 3 buckets ahead of bucket 0 is bucket 3*MIN -> missing buckets 1*MIN and 2*MIN (2 buckets)
    guard.pushTick({ t: 3 * MIN, price: 110, size: 1 });

    expect(gapEvents).toEqual([{ from: MIN, to: 2 * MIN }]);
    expect(guard.getGaps()).toEqual([{ from: MIN, to: 2 * MIN }]);
    expect(guard.getStats().gapsOpened).toBe(1);

    // Jump again to bucket 6*MIN -> gap [4*MIN, 5*MIN]
    // Actually let's test splitting a 3-bucket gap [4*MIN, 6*MIN] by jumping to 7*MIN and inserting 5*MIN:
    guard.pushTick({ t: 7 * MIN, price: 120, size: 1 });
    expect(guard.getGaps()).toEqual([
      { from: MIN, to: 2 * MIN },
      { from: 4 * MIN, to: 6 * MIN },
    ]);

    // Late tick inside [4*MIN, 6*MIN] at 5*MIN splits the gap into [4*MIN, 4*MIN] and [6*MIN, 6*MIN]
    guard.pushTick({ t: 5 * MIN + 500, price: 115, size: 2 });
    expect(guard.getGaps()).toEqual([
      { from: MIN, to: 2 * MIN },
      { from: 4 * MIN, to: 4 * MIN },
      { from: 6 * MIN, to: 6 * MIN },
    ]);
    expect(store.flagsAt(store.indexOf(5 * MIN))).toBe(Provenance.LIVE | Provenance.REVISED);

    // mergeHistory fills all remaining gaps
    guard.mergeHistory([
      { time: MIN, open: 101, high: 103, low: 100, close: 102, volume: 10 },
      { time: 2 * MIN, open: 102, high: 105, low: 101, close: 104, volume: 12 },
      { time: 4 * MIN, open: 111, high: 114, low: 110, close: 113, volume: 8 },
      { time: 6 * MIN, open: 116, high: 119, low: 115, close: 118, volume: 9 },
    ]);

    expect(guard.getGaps()).toEqual([]);
    expect(guard.getStats().gapsFilled).toBe(3);
    expect(guard.getStats().backfilledBars).toBe(4);
    expect(backfillEvents).toEqual([{ from: MIN, to: 6 * MIN, count: 4 }]);
  });

  it('mergeHistory replaces closed bars but merges the current live bucket', () => {
    const store = new SeriesStore();
    const guard = new FeedGuard(store, { baseInterval: MIN });

    guard.setHistory([
      { time: 0, open: 100, high: 102, low: 99, close: 101, volume: 10 },
    ]);
    // Live ticks in bucket 1*MIN
    guard.pushTick({ t: MIN + 1000, price: 101, size: 2 });
    guard.pushTick({ t: MIN + 2000, price: 104, size: 3 });

    // mergeHistory arrives with authoritative closed bar 0 and snapshot for live bucket 1*MIN
    guard.mergeHistory([
      { time: 0, open: 100, high: 103, low: 98, close: 102, volume: 25 },
      { time: MIN, open: 101, high: 106, low: 99, close: 100, volume: 4 },
    ]);

    // Closed bar 0 was replaced authoritatively
    const bar0 = store.getBar(0);
    expect(bar0).toEqual({ time: 0, open: 100, high: 103, low: 98, close: 102, volume: 25 });
    expect(store.flagsAt(0)).toBe(Provenance.BACKFILLED);

    // Live bucket 1*MIN merged: max high (106), min low (99), kept live close (104)
    const bar1 = store.getBar(1);
    expect(bar1.high).toBe(106);
    expect(bar1.low).toBe(99);
    expect(bar1.close).toBe(104);
    expect(store.flagsAt(1)).toBe(Provenance.LIVE | Provenance.BACKFILLED);
  });
});
