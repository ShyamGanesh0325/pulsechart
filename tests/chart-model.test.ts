import { describe, expect, it } from 'vitest';
import { ChartModel } from '../src/core/chart-model';
import type { Bar } from '../src/core/types';

const MIN = 60_000;

describe('ChartModel', () => {
  it('buildBaseScene with 50,000 bars only processes and emits visible candles', () => {
    const model = new ChartModel({ maxBars: 50_000 });
    const bars: Bar[] = [];
    const t0 = 1_700_000_000_000;

    for (let i = 0; i < 50_000; i++) {
      const p = 100 + Math.sin(i * 0.01) * 10;
      bars.push({
        time: t0 + i * MIN,
        open: p,
        high: p + 1,
        low: p - 1,
        close: p + 0.5,
        volume: 10 + (i % 50),
      });
    }

    model.setHistory(bars);
    const scene = model.buildBaseScene(800, 400);

    // At default spacing (~10px) and ~730px plot width, ~73 bars are visible (not 50,000!)
    const candleCount = scene.candles.length / 7;
    expect(candleCount).toBeGreaterThan(10);
    expect(candleCount).toBeLessThan(120);
    expect(scene.volumes.length / 3).toBe(candleCount);
  });

  it('uses LOD min/max lines when zoomed out below 2px spacing', () => {
    const model = new ChartModel({ maxBars: 5_000 });
    const bars: Bar[] = [];
    const t0 = 1_700_000_000_000;

    for (let i = 0; i < 2_000; i++) {
      bars.push({
        time: t0 + i * MIN,
        open: 100,
        high: 105,
        low: 95,
        close: 101,
        volume: 20,
      });
    }

    model.setHistory(bars);
    model.fitAll(); // 2000 bars in ~730px -> spacing = 1px (< 2px)
    const scene = model.buildBaseScene(800, 400);

    expect(scene.candles.length).toBe(0);
    expect(scene.lodLines).toBeDefined();
    expect(scene.lodLines!.length).toBeGreaterThan(0);
    expect(scene.lodLines!.length % 3).toBe(0);
  });

  it('supports timeframe switching, crosshair snapping, and destroy()', () => {
    const model = new ChartModel();
    const t0 = 1_700_000_100_000; // aligned to 5m (300_000ms)
    const bars: Bar[] = [];
    for (let i = 0; i < 180; i++) {
      bars.push({
        time: t0 + i * MIN,
        open: 100 + i,
        high: 102 + i,
        low: 99 + i,
        close: 101 + i,
        volume: 5,
      });
    }

    model.setHistory(bars);
    model.setTimeframe('5m');
    const base = model.buildBaseScene(800, 400);
    expect(base.candles.length / 7).toBe(36);

    model.setCrosshair(400, 200);
    const overlay = model.buildOverlayScene(800, 400);
    expect(overlay.crosshair).toBeDefined();
    expect(overlay.legend?.timeframe).toBe('5m');

    model.destroy();
    expect(model.listenerCount()).toBe(0);
  });
});
