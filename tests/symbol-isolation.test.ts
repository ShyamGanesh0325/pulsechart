import { afterEach, describe, expect, it, vi } from 'vitest';
import { WsFeed } from '../demo/ws-feed';
import { ChartModel } from '../src/core/chart-model';
import { TimeScale } from '../src/core/time-scale';

const MIN = 60_000;
const HOUR = 3_600_000;

describe('Cross-symbol isolation', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('rejects a late tick or bar with a different or missing symbol and increments wrongSymbol', () => {
    const model = new ChartModel();
    model.setSeries({ symbol: 'ETH-USD' });
    model.setHistory([
      { time: 0, open: 2450, high: 2460, low: 2440, close: 2455, volume: 10 },
      { time: MIN, open: 2455, high: 2465, low: 2450, close: 2460, volume: 10 },
    ]);

    // Delayed BTC tick arrives after switching to ETH
    model.pushTick({ t: 500, price: 42_500, size: 1, symbol: 'BTC-USD' });
    // Tick missing symbol altogether when series symbol is active
    model.pushTick({ t: 600, price: 42_600, size: 1 });
    model.pushBar({
      time: 0,
      open: 42_000,
      high: 43_000,
      low: 41_000,
      close: 42_500,
      volume: 5,
      symbol: 'BTC-USD',
    });

    const stats = model.getStats();
    expect(stats.wrongSymbol).toBe(3);

    // ETH price scale was not blown up
    const base = model.buildBaseScene(800, 400);
    expect(base.priceLabels.every((l) => Number(l.text) < 3000)).toBe(true);
  });

  it('setSeries with a new symbol resets store, gaps, dedupe ring, aggregator caches, and stats', () => {
    const model = new ChartModel();
    model.setSeries({ symbol: 'BTC-USD' });
    model.setHistory([
      { time: 0, open: 42_000, high: 42_100, low: 41_900, close: 42_050, volume: 10 },
      { time: 3 * MIN, open: 42_100, high: 42_200, low: 42_000, close: 42_150, volume: 10 },
    ]);
    model.pushTick({ t: 3 * MIN + 500, price: 42_160, size: 1, id: 'dup-1', symbol: 'BTC-USD' });
    model.pushTick({ t: 3 * MIN + 500, price: 42_160, size: 1, id: 'dup-1', symbol: 'BTC-USD' });
    expect(model.getStats().duplicates).toBe(1);

    // Switch to ETH-USD
    model.setSeries({ symbol: 'ETH-USD' });
    expect(model.getStats()).toEqual({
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
    expect(model.buildBaseScene(800, 400).candles.length).toBe(0);
    expect(model.buildBaseScene(800, 400).gaps.length).toBe(0);

    // Same id 'dup-1' is accepted after reset
    model.pushTick({ t: 3 * MIN + 500, price: 2450, size: 1, id: 'dup-1', symbol: 'ETH-USD' });
    expect(model.getStats().duplicates).toBe(0);
    expect(model.buildBaseScene(800, 400).candles.length).toBe(7);
  });

  it('ignores a stale fetchHistory response arriving after setSymbol', async () => {
    const resolvers: Array<(value: unknown) => void> = [];
    const fetchMock = vi.fn((_url: string, init?: { signal?: AbortSignal }) => {
      return new Promise((resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('Aborted')));
        resolvers.push(resolve);
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    class FakeWebSocket {
      static OPEN = 1;
      readyState = 1;
      onopen: (() => void) | null = null;
      onmessage: ((e: { data: string }) => void) | null = null;
      onclose: (() => void) | null = null;
      onerror: (() => void) | null = null;
      send = vi.fn();
      close = vi.fn();
      constructor() {
        queueMicrotask(() => this.onopen?.());
      }
    }
    vi.stubGlobal('WebSocket', FakeWebSocket);

    const onHistory = vi.fn();
    const feed = new WsFeed({
      onHistory,
      onBackfill: vi.fn(),
      onTick: vi.fn(),
      onConnectionState: vi.fn(),
    });

    feed.start('BTC-USD');
    await Promise.resolve(); // allow FakeWebSocket onopen microtask to start BTC fetch

    // Switch to ETH-USD before BTC fetch resolves
    const switchPromise = feed.setSymbol('ETH-USD');

    // Resolve stale BTC fetch (if not aborted) and ETH fetch
    for (const r of resolvers) {
      r({
        ok: true,
        json: async () => ({
          bars: [{ time: 0, open: 2450, high: 2460, low: 2440, close: 2455, volume: 1 }],
        }),
      });
    }
    await switchPromise;

    // Only ETH-USD history was delivered (once), never BTC-USD
    expect(onHistory).toHaveBeenCalledTimes(1);
    feed.destroy();
  });
});

describe('Sparse timeframe fit and pan clamping', () => {
  it('expands spacing to ~80% of plot width when switched timeframe is < 40% wide', () => {
    const ts = new TimeScale(MIN);
    ts.setPlotBounds(0, 800);
    // 10 hours of 1m data -> 600 bars at 10px = 6000px
    const firstTime = 0;
    const lastTime = 600 * MIN;
    ts.scrollToLive(lastTime / MIN);

    // Switch to 4h: only ~3 bars -> 3 * 10 = 30px (< 40% of 800 = 320px)
    ts.switchTimeframe(4 * HOUR, lastTime, firstTime);
    expect(ts.spacing).toBeGreaterThan(10);
    expect(ts.spacing).toBeLessThanOrEqual(60);
    expect(ts.followLive).toBe(true);
  });

  it('clamps pan so at most 50% of the plot can be empty on either side', () => {
    const ts = new TimeScale(MIN);
    ts.setPlotBounds(0, 800);
    // spacing = 10 -> 80 bars on screen -> halfScreen = 40 bars
    ts.scrollToLive(100);

    // Pan way right (into future empty space)
    ts.pan(-5000, 0, 100);
    expect(ts.rightL).toBeLessThanOrEqual(100 + 40);

    // Pan way left (into past empty space)
    ts.pan(10_000, 0, 100);
    expect(ts.rightL).toBeGreaterThanOrEqual(0 + 40);
  });
});
