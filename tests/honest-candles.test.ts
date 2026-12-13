import { describe, expect, it } from 'vitest';
import { Aggregator } from '../src/core/aggregator';
import { ChartModel } from '../src/core/chart-model';
import { FeedGuard } from '../src/core/feed-guard';
import { SeriesStore } from '../src/core/series-store';
import { Provenance } from '../src/core/types';

const MIN = 60_000;

describe('W1 Honest Candles (provenance + feed health)', () => {
  it('tracks per-bar lateCount in Uint16Array and propagates flags + lateCount through timeframe aggregation', () => {
    const baseStore = new SeriesStore();
    const guard = new FeedGuard(baseStore, { baseInterval: MIN });
    const agg = new Aggregator(baseStore, MIN, ['5m']);

    // Aligned 5m bucket: 0, 60_000, 120_000, and live bucket at 300_000
    guard.setHistory([
      { time: 0, open: 100, high: 101, low: 99, close: 100, volume: 10 },
      { time: MIN, open: 100, high: 102, low: 99, close: 101, volume: 10 },
      { time: 5 * MIN, open: 105, high: 106, low: 104, close: 105, volume: 10 },
    ]);
    agg.rebuildAll();

    // Two late ticks into 1m bar at 0, one late tick into 1m bar at MIN, and one late tick inserting gap at 2*MIN
    const m1 = guard.pushTick({ t: 500, price: 98, size: 1 });
    const m2 = guard.pushTick({ t: 1000, price: 103, size: 1 });
    const m3 = guard.pushTick({ t: MIN + 500, price: 100, size: 1 });
    const m4 = guard.pushTick({ t: 2 * MIN + 500, price: 102, size: 1 });

    expect(baseStore.lateCountAt(baseStore.indexOf(0))).toBe(2);
    expect(baseStore.lateCountAt(baseStore.indexOf(MIN))).toBe(1);
    expect(baseStore.lateCountAt(baseStore.indexOf(2 * MIN))).toBe(1);

    if (m1) agg.onBaseUpdate(m1.fromTime, m1.toTime);
    if (m2) agg.onBaseUpdate(m2.fromTime, m2.toTime);
    if (m3) agg.onBaseUpdate(m3.fromTime, m3.toTime);
    if (m4) agg.onBaseUpdate(m4.fromTime, m4.toTime);

    const store5m = agg.getStore('5m');
    expect(store5m.lateCountAt(0)).toBe(4);
    expect(store5m.flagsAt(0)).toBe(Provenance.HISTORY | Provenance.LIVE | Provenance.REVISED);
    expect(store5m.lateCountAt(1)).toBe(0);
    expect(store5m.flagsAt(1)).toBe(Provenance.HISTORY);
  });

  it('formats provenance in crosshair legend with late tick count and respects showDataQuality', () => {
    const model = new ChartModel({ staleAfterMs: 3000 });
    const t0 = 1_700_000_100_000;

    model.setHistory([
      { time: t0, open: 100, high: 101, low: 99, close: 100, volume: 10 },
      { time: t0 + 3 * MIN, open: 102, high: 103, low: 101, close: 102, volume: 10 },
    ]);

    // 2 late ticks into t0
    model.pushTick({ t: t0 + 500, price: 99, size: 1 }, 1000);
    model.pushTick({ t: t0 + 600, price: 102, size: 1 }, 1100);

    const base = model.buildBaseScene(800, 400, undefined, 1500, t0 + 3 * MIN + 1000);
    expect(base.gaps.length).toBe(1);
    expect(base.gaps[0].label).toBe('no data · 2m');
    expect(base.markers.length).toBe(1);
    expect(base.feedHealth?.status).toBe('live');
    expect(base.feedHealth?.label).toBe('● Live');

    // Stale after staleAfterMs (1100 + 7000 = 8100 -> 7s stale)
    const staleBase = model.buildBaseScene(800, 400, undefined, 8100, t0 + 3 * MIN + 8000);
    expect(staleBase.feedHealth?.status).toBe('stale');
    expect(staleBase.feedHealth?.label).toBe('◐ Stale 7s');
    expect(staleBase.lastPrice?.stale).toBe(true);

    // Reconnecting overrides stale
    model.setConnectionState('reconnecting');
    const reconBase = model.buildBaseScene(800, 400, undefined, 8100, t0 + 3 * MIN + 8000);
    expect(reconBase.feedHealth?.status).toBe('reconnecting');
    expect(reconBase.feedHealth?.label).toBe('○ Reconnecting');

    // Hover over t0 bar -> legend shows late tick count
    const x0 = base.candles[0];
    model.setCrosshair(x0, 200);
    const overlay = model.buildOverlayScene(800, 400);
    expect(overlay.legend?.provenanceText).toContain('revised by 2 late ticks');

    // Turn off showDataQuality -> gaps, bands, markers, feedHealth omitted
    model.setShowDataQuality(false);
    const cleanBase = model.buildBaseScene(800, 400, undefined, 8100, t0 + 3 * MIN + 8000);
    expect(cleanBase.showDataQuality).toBe(false);
    expect(cleanBase.gaps).toEqual([]);
    expect(cleanBase.bands).toEqual([]);
    expect(cleanBase.markers).toEqual([]);
    expect(cleanBase.feedHealth).toBeUndefined();
  });
});
