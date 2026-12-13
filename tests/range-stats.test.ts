import { describe, expect, it, vi } from 'vitest';
import { ChartModel } from '../src/core/chart-model';
import { computeRangeStats } from '../src/core/range-stats';
import { SeriesStore } from '../src/core/series-store';
import { Provenance } from '../src/core/types';

const MIN = 60_000;

describe('W2 RangeStats (pure)', () => {
  it('matches hand-computed values for delta, drawdown, run-up, volatility, VWAP, and data quality', () => {
    const store = new SeriesStore();
    // Bar 0 (t=0): o=100, h=120, l=95, c=110, v=10, HISTORY
    // Bar 1 (t=MIN): o=110, h=115, l=90, c=95, v=20, LIVE|REVISED
    // (t=2*MIN is a gap!)
    // Bar 2 (t=3*MIN): o=95, h=135, l=92, c=130, v=30, BACKFILLED
    store.append(0, 100, 120, 95, 110, 10, 0, 0, Provenance.HISTORY);
    store.append(MIN, 110, 115, 90, 95, 20, MIN, MIN, Provenance.LIVE | Provenance.REVISED);
    store.append(3 * MIN, 95, 135, 92, 130, 30, 3 * MIN, 3 * MIN, Provenance.BACKFILLED);

    const gaps = [{ from: 2 * MIN, to: 2 * MIN }];
    const stats = computeRangeStats(store, gaps, 0, 3 * MIN, MIN, 5 * MIN);

    expect(stats.bars).toBe(3);
    expect(stats.firstOpen).toBe(100);
    expect(stats.lastClose).toBe(130);
    expect(stats.deltaAbs).toBe(30);
    expect(stats.deltaPct).toBeCloseTo(30, 8);

    expect(stats.high).toBe(135);
    expect(stats.highTime).toBe(3 * MIN);
    expect(stats.low).toBe(90);
    expect(stats.lowTime).toBe(MIN);

    // Peak 120 at bar 0 -> trough 90 at bar 1: (120 - 90) / 120 * 100 = 25%
    expect(stats.maxDrawdownPct).toBeCloseTo(25, 8);
    // Trough 90 at bar 1 -> peak 135 at bar 2: (135 - 90) / 90 * 100 = 50%
    expect(stats.maxRunupPct).toBeCloseTo(50, 8);

    // Log returns: r1 = ln(95/110), r2 = ln(130/95)
    const r1 = Math.log(95 / 110);
    const r2 = Math.log(130 / 95);
    const mean = (r1 + r2) / 2;
    const expectedVol = Math.sqrt(((r1 - mean) ** 2 + (r2 - mean) ** 2) / 1);
    expect(stats.volatility).toBeCloseTo(expectedVol, 10);
    expect(stats.volatilityTf).toBeCloseTo(expectedVol * Math.sqrt(5), 10);

    // Typical prices:
    // bar 0: (120+95+110)/3 = 325/3 -> *10 = 3250/3
    // bar 1: (115+90+95)/3 = 100 -> *20 = 2000
    // bar 2: (135+92+130)/3 = 357/3 = 119 -> *30 = 3570
    const expectedVwap = (3250 / 3 + 2000 + 3570) / 60;
    expect(stats.totalVolume).toBe(60);
    expect(stats.vwap).toBeCloseTo(expectedVwap, 8);

    expect(stats.gaps).toBe(1);
    expect(stats.revisedBars).toBe(1);
    expect(stats.backfilledBars).toBe(1);
  });
});

describe('W2 Range Inspector in ChartModel', () => {
  it('supports selection, pin (max 5), live-edge updates, timeframe persistence, and rangeSelect event', () => {
    const model = new ChartModel();
    const t0 = 1_700_000_100_000;
    const bars = [];
    for (let i = 0; i < 10; i++) {
      bars.push({
        time: t0 + i * MIN,
        open: 100 + i,
        high: 102 + i,
        low: 99 + i,
        close: 101 + i,
        volume: 10,
      });
    }
    model.setHistory(bars);
    model.buildBaseScene(800, 400);

    const onRangeSelect = vi.fn();
    model.on('rangeSelect', onRangeSelect);

    // Select range touching the live edge (right side past last bar)
    const stats = model.setRangeByPixels(620, 760, true);
    expect(stats).not.toBeNull();
    expect(onRangeSelect).toHaveBeenCalledTimes(1);

    // Pin it
    expect(model.pinRange()).toBe(true);
    const beforeBars = model.getRanges()[0].bars;

    // Push a new live bar -> live-edge pinned range updates live!
    model.pushTick({ t: t0 + 10 * MIN + 500, price: 120, size: 5 });
    expect(model.getRanges()[0].bars).toBe(beforeBars + 1);
    expect(model.getRanges()[0].high).toBe(120);

    // Switch timeframe -> pinned range survives in time
    model.setTimeframe('5m');
    const overlay = model.buildOverlayScene(800, 400);
    expect(overlay.ranges.length).toBe(1);
    expect(overlay.ranges[0].pinned).toBe(true);

    // Pin 5 more ranges -> capped at max 5
    for (let k = 0; k < 5; k++) {
      model.setRangeByPixels(100 + k * 20, 200 + k * 20, false);
      model.pinRange();
    }
    expect(model.getRanges().length).toBe(5);
  });
});
