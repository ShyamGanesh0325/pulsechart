import { describe, expect, it } from 'vitest';
import { Aggregator } from '../src/core/aggregator';
import { FeedGuard } from '../src/core/feed-guard';
import { SeriesStore } from '../src/core/series-store';
import { parseTimeframe, type Bar } from '../src/core/types';

const MIN = 60_000;

function createRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

function bruteForceResample(baseStore: SeriesStore, tf: string): Array<Bar & { flags: number }> {
  const tfMs = parseTimeframe(tf);
  const buckets = new Map<number, Bar & { flags: number }>();

  for (let i = 0; i < baseStore.length; i++) {
    const b = baseStore.getBar(i);
    const flags = baseStore.flagsAt(i);
    const bucket = Math.floor(b.time / tfMs) * tfMs;
    const existing = buckets.get(bucket);
    if (!existing) {
      buckets.set(bucket, {
        time: bucket,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
        volume: b.volume,
        flags,
      });
    } else {
      existing.high = Math.max(existing.high, b.high);
      existing.low = Math.min(existing.low, b.low);
      existing.close = b.close;
      existing.volume += b.volume;
      existing.flags |= flags;
    }
  }

  return Array.from(buckets.values()).sort((a, b) => a.time - b.time);
}

describe('Aggregator property test', () => {
  it('matches brute-force resample for 5m, 15m, 1h across 2,000 random base bars and random live/late updates', () => {
    const rng = createRng(1337);
    const baseStore = new SeriesStore(10_000);
    const guard = new FeedGuard(baseStore, { baseInterval: MIN });
    const agg = new Aggregator(baseStore, MIN, ['5m', '15m', '1h']);

    const t0 = 1_700_000_040_000; // aligned or unaligned; FeedGuard floors to MIN
    const baseT0 = Math.floor(t0 / MIN) * MIN;
    let price = 1000;

    // Build 2,000 random base bars with occasional gaps (~5% chance to skip 1-3 minutes)
    const history: Bar[] = [];
    let currentT = baseT0;
    for (let i = 0; i < 2000; i++) {
      if (rng() < 0.05) {
        currentT += (1 + Math.floor(rng() * 3)) * MIN;
      }
      const open = price;
      const delta = (rng() - 0.5) * 10;
      const close = Math.max(1, open + delta);
      const high = Math.max(open, close) + rng() * 5;
      const low = Math.max(0.5, Math.min(open, close) - rng() * 5);
      const volume = 1 + rng() * 100;
      history.push({ time: currentT, open, high, low, close, volume });
      price = close;
      currentT += MIN;
    }

    guard.setHistory(history);
    agg.rebuildAll();

    // Perform 300 random live and late tick updates
    const minTime = baseStore.timeAt(0);
    let maxTime = baseStore.timeAt(baseStore.length - 1);

    for (let step = 0; step < 300; step++) {
      let tickT: number;
      if (rng() < 0.5) {
        // Live update: same or next bucket
        maxTime += rng() < 0.3 ? MIN : 0;
        tickT = maxTime + Math.floor(rng() * (MIN - 1));
      } else {
        // Late update: random timestamp within [minTime, maxTime]
        const span = maxTime - minTime;
        tickT = minTime + Math.floor(rng() * (span + 1));
      }
      const tickPrice = Math.max(1, price + (rng() - 0.5) * 20);
      const tickSize = rng() * 10;

      const mut = guard.pushTick({ t: tickT, price: tickPrice, size: tickSize });
      if (mut) {
        agg.onBaseUpdate(mut.fromTime, mut.toTime);
      }
    }

    // Compare incremental TF stores against brute-force resample
    for (const tf of ['5m', '15m', '1h']) {
      const expected = bruteForceResample(baseStore, tf);
      const actualStore = agg.getStore(tf);

      expect(actualStore.length).toBe(expected.length);
      for (let i = 0; i < expected.length; i++) {
        const exp = expected[i];
        const act = actualStore.getBar(i);
        expect(act.time).toBe(exp.time);
        expect(act.open).toBeCloseTo(exp.open, 10);
        expect(act.high).toBeCloseTo(exp.high, 10);
        expect(act.low).toBeCloseTo(exp.low, 10);
        expect(act.close).toBeCloseTo(exp.close, 10);
        expect(act.volume).toBeCloseTo(exp.volume, 10);
        expect(actualStore.flagsAt(i)).toBe(exp.flags);
      }
    }
  });

  it('treats a TF bucket as a gap only if all its base slots are gaps', () => {
    const baseStore = new SeriesStore();
    const guard = new FeedGuard(baseStore, { baseInterval: MIN });
    const agg = new Aggregator(baseStore, MIN, ['5m']);

    // 5m bucket at 0..4*MIN has 1 bar; 5m bucket at 5*MIN..9*MIN has 0 bars; 5m bucket at 10*MIN has 1 bar
    guard.setHistory([
      { time: 0, open: 100, high: 101, low: 99, close: 100, volume: 1 },
      { time: 10 * MIN, open: 105, high: 106, low: 104, close: 105, volume: 1 },
    ]);
    agg.rebuildAll();

    expect(agg.isGapBucket('5m', 0)).toBe(false);
    expect(agg.isGapBucket('5m', 5 * MIN)).toBe(true);
    expect(agg.isGapBucket('5m', 10 * MIN)).toBe(false);
  });
});
