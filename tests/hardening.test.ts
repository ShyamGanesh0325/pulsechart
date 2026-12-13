import { describe, expect, it } from 'vitest';
import { ChartModel } from '../src/core/chart-model';
import { hitTestRangeEdge } from '../src/render/canvas/canvas-renderer';

const MIN = 60_000;

describe('Range edge hit-testing (CSS px vs DPR)', () => {
  it('hits left and right handles within ±8 CSS px regardless of DPR', () => {
    const targets = [
      { id: 1, leftHandleX: 120, rightHandleX: 300, plotY: 12, plotH: 360 },
    ];

    expect(hitTestRangeEdge(targets, 112, 100, 8)).toEqual({ id: 1, edge: 'left' });
    expect(hitTestRangeEdge(targets, 128, 100, 8)).toEqual({ id: 1, edge: 'left' });
    expect(hitTestRangeEdge(targets, 111, 100, 8)).toBeNull();

    expect(hitTestRangeEdge(targets, 294, 200, 8)).toEqual({ id: 1, edge: 'right' });
    expect(hitTestRangeEdge(targets, 308, 200, 8)).toEqual({ id: 1, edge: 'right' });
    expect(hitTestRangeEdge(targets, 309, 200, 8)).toBeNull();

    // Outside vertical plot bounds
    expect(hitTestRangeEdge(targets, 120, 5, 8)).toBeNull();
    expect(hitTestRangeEdge(targets, 120, 380, 8)).toBeNull();
  });
});

describe('Live-edge clamping & hardening edge cases', () => {
  it('clamps range selection past the last bar to the live edge and marks liveEdge=true', () => {
    const model = new ChartModel();
    const t0 = 1_700_000_100_000;
    model.setHistory([
      { time: t0, open: 100, high: 102, low: 99, close: 101, volume: 10 },
      { time: t0 + MIN, open: 101, high: 103, low: 100, close: 102, volume: 10 },
    ]);
    model.buildBaseScene(800, 400);

    // Drag past the right-most bar (into rightMarginBars empty area)
    const stats = model.setRangeByPixels(680, 790, true)!;
    expect(stats.toTime).toBe(t0 + MIN);

    const overlay = model.buildOverlayScene(800, 400);
    expect(overlay.ranges[0].liveEdge).toBe(true);
    expect(overlay.ranges[0].toTime).toBe(t0 + MIN);

    // New tick advances live bar -> live-edge range updates automatically
    model.pushTick({ t: t0 + 2 * MIN + 500, price: 110, size: 5 });
    expect(model.getRanges()[0].bars).toBe(3);
    expect(model.getRanges()[0].high).toBe(110);

    // Range fully in history -> liveEdge must be false and must NOT update on new ticks
    const histRange = model.setRangeByPixels(660, 680, true)!;
    expect(histRange.toTime).toBeLessThan(t0 + 2 * MIN);
    const histOverlay = model.buildOverlayScene(800, 400);
    expect(histOverlay.ranges[0].liveEdge).toBe(false);
    const prevBars = histOverlay.ranges[0].bars;

    model.pushTick({ t: t0 + 3 * MIN + 500, price: 115, size: 5 });
    expect(model.getRanges()[0].bars).toBe(prevBars);
  });

  it('never throws on empty history, single bar, all-equal prices, resize to 0 width, or rapid TF switching', () => {
    const model = new ChartModel();
    expect(() => model.buildBaseScene(800, 400)).not.toThrow();
    expect(() => model.buildOverlayScene(800, 400)).not.toThrow();
    expect(() => model.resize(0, 0)).not.toThrow();
    expect(() => model.buildBaseScene(0, 0)).not.toThrow();

    // Single bar with all-equal prices
    const t0 = 1_700_000_100_000;
    model.setHistory([{ time: t0, open: 100, high: 100, low: 100, close: 100, volume: 0 }]);
    model.resize(800, 400);
    const singleScene = model.buildBaseScene(800, 400);
    expect(singleScene.candles.length).toBe(7);

    // Rapid timeframe switching
    for (const tf of ['1m', '5m', '15m', '1h', '4h', '1m', '4h', '5m']) {
      model.setTimeframe(tf);
      model.buildBaseScene(800, 400);
      model.buildOverlayScene(800, 400);
    }

    model.destroy();
    expect(model.listenerCount()).toBe(0);
  });
});
