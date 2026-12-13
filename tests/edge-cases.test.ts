import { describe, expect, it } from 'vitest';
import { Aggregator } from '../src/core/aggregator';
import { FeedGuard } from '../src/core/feed-guard';
import { SeriesStore } from '../src/core/series-store';
import { Provenance, type Bar } from '../src/core/types';

const MIN = 60_000;

describe('Core edge-case audit', () => {
  it('A. Late-tick open/close correctness and REVISED flag rule', () => {
    const store = new SeriesStore();
    const guard = new FeedGuard(store, { baseInterval: MIN });

    guard.setHistory([
      { time: 0, open: 100, high: 101, low: 99, close: 100, volume: 10 },
      { time: 60_000, open: 100, high: 102, low: 98, close: 101, volume: 10 },
    ]);

    guard.pushTick({ t: 120_500, price: 10, size: 1 });
    let bar = store.getBar(store.indexOf(120_000));
    expect(bar).toEqual({ time: 120_000, open: 10, high: 10, low: 10, close: 10, volume: 1 });

    guard.pushTick({ t: 150_000, price: 12, size: 1 });
    bar = store.getBar(store.indexOf(120_000));
    expect(bar.high).toBe(12);
    expect(bar.close).toBe(12);

    // Late within same bucket, between firstTickT (120_500) and lastTickT (150_000)
    guard.pushTick({ t: 121_000, price: 11, size: 1 });
    bar = store.getBar(store.indexOf(120_000));
    expect(bar.open).toBe(10);
    expect(bar.close).toBe(12);
    expect(bar.high).toBe(12);
    expect(bar.low).toBe(10);
    expect(bar.volume).toBe(3);

    // Earlier than firstTickT -> updates open and low, close stays 12
    guard.pushTick({ t: 120_100, price: 8, size: 1 });
    const idx120 = store.indexOf(120_000);
    bar = store.getBar(idx120);
    expect(bar.open).toBe(8);
    expect(bar.low).toBe(8);
    expect(bar.close).toBe(12);
    // Per SPEC 3.3 step 4: REVISED and stats.late only for b < last
    expect(store.flagsAt(idx120) & Provenance.REVISED).toBe(0);
    expect(guard.getStats().late).toBe(0);

    // Tick into bucket OLDER than last (60_000 < 120_000) sets REVISED and increments stats.late
    guard.pushTick({ t: 60_500, price: 99, size: 2 });
    const idx60 = store.indexOf(60_000);
    expect(store.flagsAt(idx60) & Provenance.REVISED).toBe(Provenance.REVISED);
    expect(guard.getStats().late).toBe(1);
  });

  it('B. Gap lifecycle: open, shrink, fill, and split in the middle', () => {
    const store = new SeriesStore();
    const guard = new FeedGuard(store, { baseInterval: MIN });
    const gapEvents: Array<{ from: number; to: number }> = [];
    guard.on('gap', (g) => gapEvents.push(g));

    guard.pushTick({ t: 120_000, price: 100, size: 1 });
    guard.pushTick({ t: 300_000, price: 110, size: 1 });

    expect(guard.getGaps()).toEqual([{ from: 180_000, to: 240_000 }]);
    expect(guard.getStats().gapsOpened).toBe(1);
    expect(gapEvents).toEqual([{ from: 180_000, to: 240_000 }]);

    // Fill bucket 180_000 -> gap shrinks to {240_000, 240_000}
    guard.pushTick({ t: 200_000, price: 104, size: 1 });
    expect(store.indexOf(180_000)).toBe(1);
    expect(guard.getGaps()).toEqual([{ from: 240_000, to: 240_000 }]);

    // Fill bucket 240_000 -> gap list empty, gapsFilled incremented
    guard.pushTick({ t: 250_000, price: 108, size: 1 });
    expect(guard.getGaps()).toEqual([]);
    expect(guard.getStats().gapsFilled).toBe(1);
    expect(store.indexOf(120_000)).toBe(0);
    expect(store.indexOf(180_000)).toBe(1);
    expect(store.indexOf(240_000)).toBe(2);
    expect(store.indexOf(300_000)).toBe(3);

    // Gap of 5 buckets: last is 300_000, jump to 660_000 -> gap [360_000, 600_000]
    guard.pushTick({ t: 660_000, price: 120, size: 1 });
    expect(guard.getGaps()).toEqual([{ from: 360_000, to: 600_000 }]);

    // Late tick into bucket 3 of the gap (480_000) splits into two gaps
    guard.pushTick({ t: 480_000, price: 115, size: 1 });
    expect(guard.getGaps()).toEqual([
      { from: 360_000, to: 420_000 },
      { from: 540_000, to: 600_000 },
    ]);
  });

  it('C. Bucket boundary: 180000 -> bucket 180000; 179999 -> bucket 120000', () => {
    const store = new SeriesStore();
    const guard = new FeedGuard(store, { baseInterval: MIN });

    guard.pushTick({ t: 179_999, price: 100, size: 1 });
    guard.pushTick({ t: 180_000, price: 101, size: 2 });

    expect(store.length).toBe(2);
    expect(store.timeAt(0)).toBe(120_000);
    expect(store.closeAt(0)).toBe(100);
    expect(store.timeAt(1)).toBe(180_000);
    expect(store.closeAt(1)).toBe(101);
  });

  it('D. Dedupe ring bounds: 4096-entry ring evicts oldest, dedupes recent and no-id ticks', () => {
    const store = new SeriesStore();
    const guard = new FeedGuard(store, { baseInterval: MIN });

    // Push 5000 ticks with unique ids
    for (let i = 0; i < 5000; i++) {
      guard.pushTick({ t: i * 10, price: 100 + (i % 10), size: 1, id: `id-${i}` });
    }
    expect(guard.getStats().duplicates).toBe(0);

    // Re-push id of 4999th (index 4998) -> still in 4096-ring -> dropped
    guard.pushTick({ t: 49_980, price: 100, size: 1, id: 'id-4998' });
    expect(guard.getStats().duplicates).toBe(1);

    // Re-push id of 1st (id-0) -> evicted from 4096-entry ring (intended bounded-memory behaviour) -> accepted
    const before = guard.getStats().duplicates;
    guard.pushTick({ t: 0, price: 100, size: 1, id: 'id-0' });
    expect(guard.getStats().duplicates).toBe(before);

    // Ticks without id deduped by t|price|size
    guard.pushTick({ t: 90_000, price: 105, size: 3 });
    guard.pushTick({ t: 90_000, price: 105, size: 3 });
    expect(guard.getStats().duplicates).toBe(before + 1);
  });

  it('E. mergeHistory vs live bucket and closed bar replacement', () => {
    const store = new SeriesStore();
    const guard = new FeedGuard(store, { baseInterval: MIN });
    const backfilledEvents: Array<{ from: number; to: number; count: number }> = [];
    guard.on('backfilled', (e) => backfilledEvents.push(e));

    guard.setHistory([
      { time: 240_000, open: 90, high: 95, low: 88, close: 92, volume: 10 },
    ]);

    // Live bar at 300_000 from ticks: o=10, h=15, l=9, c=11
    guard.pushTick({ t: 300_000, price: 10, size: 1 });
    guard.pushTick({ t: 301_000, price: 15, size: 1 });
    guard.pushTick({ t: 302_000, price: 9, size: 1 });
    guard.pushTick({ t: 303_000, price: 11, size: 1 });

    guard.mergeHistory([
      { time: 240_000, open: 91, high: 96, low: 89, close: 94, volume: 20 },
      { time: 300_000, open: 10, high: 14, low: 8, close: 13, volume: 10 },
    ]);

    // Closed older bar fully replaced with BACKFILLED flag
    const closedBar = store.getBar(store.indexOf(240_000));
    expect(closedBar).toEqual({ time: 240_000, open: 91, high: 96, low: 89, close: 94, volume: 20 });
    expect(store.flagsAt(store.indexOf(240_000))).toBe(Provenance.BACKFILLED);

    // Live bucket merged: h=15, l=8, c=11 (live close kept), o=10, volume=max(live=4, history=10)=10
    const liveBar = store.getBar(store.indexOf(300_000));
    expect(liveBar.open).toBe(10);
    expect(liveBar.high).toBe(15);
    expect(liveBar.low).toBe(8);
    expect(liveBar.close).toBe(11);
    expect(liveBar.volume).toBe(10);
    expect(store.flagsAt(store.indexOf(300_000))).toBe(Provenance.LIVE | Provenance.BACKFILLED);

    expect(backfilledEvents).toEqual([{ from: 240_000, to: 300_000, count: 2 }]);
  });

  it('F. setHistory sorts unsorted input, dedupes same time (last wins), rejects invalid bars, and resets stats', () => {
    const store = new SeriesStore();
    const guard = new FeedGuard(store, { baseInterval: MIN });

    // Generate some stats before setHistory
    guard.pushTick({ t: Number.NaN, price: 100, size: 1 });
    expect(guard.getStats().invalid).toBe(1);

    guard.setHistory([
      { time: 120_000, open: 102, high: 105, low: 101, close: 104, volume: 5 },
      { time: 0, open: 100, high: 102, low: 99, close: 101, volume: 10 },
      { time: 60_000, open: 101, high: 103, low: 100, close: 102, volume: 8 },
      // Duplicate timestamp 60_000 -> last wins
      { time: 60_000, open: 101, high: 104, low: 100, close: 103, volume: 12 },
      // Invalid bars -> rejected
      { time: Number.NaN, open: 100, high: 101, low: 99, close: 100, volume: 1 },
      { time: 180_000, open: 100, high: 95, low: 99, close: 100, volume: 1 },
    ]);

    expect(store.length).toBe(3);
    expect(store.timeAt(0)).toBe(0);
    expect(store.timeAt(1)).toBe(60_000);
    expect(store.closeAt(1)).toBe(103);
    expect(store.volumeAt(1)).toBe(12);
    expect(store.timeAt(2)).toBe(120_000);
    expect(guard.getStats()).toEqual({
      received: 0,
      duplicates: 0,
      late: 0,
      invalid: 0,
      tooOld: 0,
      wrongSymbol: 0,
      gapsOpened: 0,
      gapsFilled: 0,
      backfilledBars: 0,
    });
  });

  it('G. Retention: maxBars=100, append 250 sequential bars, indexOf works, and tooOld ticks dropped', () => {
    const store = new SeriesStore(100);
    const guard = new FeedGuard(store, { baseInterval: MIN });

    for (let i = 0; i < 250; i++) {
      guard.pushTick({ t: i * MIN, price: 100 + i, size: 1 });
      expect(store.length).toBeLessThanOrEqual(100);
    }

    expect(store.length).toBeLessThanOrEqual(100);
    const oldest = store.timeAt(0);
    const newest = store.timeAt(store.length - 1);
    expect(newest).toBe(249 * MIN);
    expect(oldest).toBeGreaterThanOrEqual(150 * MIN);

    for (let i = 0; i < store.length; i++) {
      expect(store.indexOf(store.timeAt(i))).toBe(i);
    }

    // Tick older than oldest retained bar -> stats.tooOld++ and dropped
    const lenBefore = store.length;
    guard.pushTick({ t: oldest - MIN, price: 50, size: 5 });
    expect(store.length).toBe(lenBefore);
    expect(guard.getStats().tooOld).toBe(1);
  });

  it('H. Invalid ticks rejected: NaN t, Infinity price, price 0, negative size', () => {
    const store = new SeriesStore();
    const guard = new FeedGuard(store, { baseInterval: MIN });

    guard.pushTick({ t: Number.NaN, price: 100, size: 1 });
    guard.pushTick({ t: 0, price: Number.POSITIVE_INFINITY, size: 1 });
    guard.pushTick({ t: 0, price: 0, size: 1 });
    guard.pushTick({ t: 0, price: 100, size: -5 });

    expect(guard.getStats().invalid).toBe(4);
    expect(store.length).toBe(0);
  });

  it('I. pushBar with version ignores older version and applies newer version', () => {
    const store = new SeriesStore();
    const guard = new FeedGuard(store, { baseInterval: MIN });

    const barV2: Bar = { time: 0, open: 100, high: 105, low: 99, close: 104, volume: 10, version: 2 };
    const barV1: Bar = { time: 0, open: 100, high: 110, low: 95, close: 109, volume: 20, version: 1 };
    const barV3: Bar = { time: 0, open: 100, high: 106, low: 98, close: 105, volume: 15, version: 3 };

    guard.pushBar(barV2);
    expect(store.closeAt(0)).toBe(104);

    guard.pushBar(barV1);
    expect(store.closeAt(0)).toBe(104);
    expect(store.volumeAt(0)).toBe(10);

    guard.pushBar(barV3);
    expect(store.closeAt(0)).toBe(105);
    expect(store.volumeAt(0)).toBe(15);
  });

  it('J. Aggregator after late data: REVISED flags propagate and 5m gap detection', () => {
    const baseStore = new SeriesStore();
    const guard = new FeedGuard(baseStore, { baseInterval: MIN });
    const agg = new Aggregator(baseStore, MIN, ['5m']);

    // Bucket 0..4*MIN (has 1m bars at 0 and 60_000 -> partially present, not a gap)
    // Bucket 5*MIN..9*MIN (all 5 base slots missing -> 5m gap)
    // Bucket 10*MIN (present)
    guard.setHistory([
      { time: 0, open: 100, high: 102, low: 99, close: 101, volume: 5 },
      { time: 60_000, open: 101, high: 103, low: 100, close: 102, volume: 5 },
      { time: 10 * MIN, open: 110, high: 112, low: 109, close: 111, volume: 5 },
    ]);
    agg.rebuildAll();

    expect(agg.isGapBucket('5m', 0)).toBe(false);
    expect(agg.isGapBucket('5m', 5 * MIN)).toBe(true);
    expect(agg.isGapBucket('5m', 10 * MIN)).toBe(false);

    // Late tick into 1m bar at 60_000 (older than last bar 10*MIN)
    const mut = guard.pushTick({ t: 60_500, price: 120, size: 3 });
    expect(mut).not.toBeNull();
    agg.onBaseUpdate(mut!.fromTime, mut!.toTime);

    const store5m = agg.getStore('5m');
    const bar5m0 = store5m.getBar(0);
    expect(bar5m0.high).toBe(120);
    expect(bar5m0.close).toBe(120);
    expect(store5m.flagsAt(0) & Provenance.REVISED).toBe(Provenance.REVISED);
  });
});
