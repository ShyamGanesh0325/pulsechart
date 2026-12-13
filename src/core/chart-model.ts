// ChartModel orchestrator: coordinates store, scales, feed guard, and buildScene(width, height).

import { Aggregator } from './aggregator';
import { Emitter, type Listener, type Unsubscribe } from './emitter';
import { FeedGuard } from './feed-guard';
import { PriceScale, type MeasureTextFn } from './price-scale';
import { computeRangeStats, type RangeStats } from './range-stats';
import type {
  BandView,
  BaseScene,
  CrosshairView,
  FeedHealthView,
  GapView,
  LegendView,
  MarkerView,
  OverlayScene,
  PlotRect,
  RangeView,
  ThemeMode,
} from './scene';
import { SeriesStore } from './series-store';
import { TimeScale } from './time-scale';
import { buildTimeTicks, formatFullTime } from './time-ticks';
import {
  Provenance,
  parseTimeframe,
  type BackfilledEvent,
  type Bar,
  type ConnectionState,
  type FeedStats,
  type GapEvent,
  type RevisedEvent,
  type Tick,
} from './types';

const PLOT_PADDING_LEFT = 8;
const PLOT_PADDING_TOP = 12;
const TIME_AXIS_HEIGHT = 26;
const DEFAULT_BASE_INTERVAL = 60_000;
const DEFAULT_STALE_AFTER_MS = 3_000;
const DEFAULT_MEASURE_TEXT: MeasureTextFn = (s) => s.length * 7;

export interface ChartModelOptions {
  theme?: ThemeMode;
  baseInterval?: number;
  timeframes?: string[];
  maxBars?: number;
  timezoneOffsetMin?: number;
  pricePrecision?: number;
  staleAfterMs?: number;
  showDataQuality?: boolean;
}

export interface ChartModelEvents extends Record<string, unknown> {
  crosshair: CrosshairView | null;
  gap: GapEvent;
  revised: RevisedEvent;
  backfilled: BackfilledEvent;
  rangeSelect: RangeStats | null;
  viewChange: { from: number; to: number; timeframe: string };
  stats: FeedStats;
}

interface StoredRange {
  id: number;
  fromTime: number;
  toTime: number;
  pinned: boolean;
  liveEdge: boolean;
  stats: RangeStats;
}

const MAX_PINNED_RANGES = 5;

export class ChartModel {
  #baseStore: SeriesStore;
  #feedGuard: FeedGuard;
  #aggregator: Aggregator;
  #timeScale: TimeScale;
  #priceScale: PriceScale;
  #emitter = new Emitter<ChartModelEvents>();

  #baseInterval: number;
  #timeframe: string;
  #timeframes: string[];
  #theme: ThemeMode;
  #timezoneOffsetMin: number;
  #staleAfterMs: number;
  #showDataQuality: boolean;
  #connectionState: ConnectionState = 'connected';
  #lastTickAt = 0;

  #symbol: string | undefined = undefined;
  #seriesName?: string;

  #width = 800;
  #height = 400;
  #crosshairPos: { x: number; y: number } | null = null;
  #bands: Array<{ from: number; to: number; count: number; createdAt: number }> = [];
  #activeRange: StoredRange | null = null;
  #pinnedRanges: StoredRange[] = [];
  #nextRangeId = 1;
  #lastDecimals = 2;
  #destroyed = false;

  constructor(options: ChartModelOptions = {}) {
    this.#baseInterval = options.baseInterval ?? DEFAULT_BASE_INTERVAL;
    this.#timeframes = options.timeframes ?? ['1m', '5m', '15m', '1h', '4h'];
    this.#timeframe = this.#timeframes[0] ?? '1m';
    this.#theme = options.theme ?? 'dark';
    this.#timezoneOffsetMin = options.timezoneOffsetMin ?? 0;
    this.#staleAfterMs = options.staleAfterMs ?? DEFAULT_STALE_AFTER_MS;
    this.#showDataQuality = options.showDataQuality ?? true;

    const maxBars = options.maxBars ?? 50_000;
    this.#baseStore = new SeriesStore(maxBars);
    this.#feedGuard = new FeedGuard(this.#baseStore, {
      baseInterval: this.#baseInterval,
      symbol: this.#symbol,
    });
    this.#aggregator = new Aggregator(this.#baseStore, this.#baseInterval, this.#timeframes);
    this.#timeScale = new TimeScale(parseTimeframe(this.#timeframe));
    this.#priceScale = new PriceScale(options.pricePrecision);

    this.#feedGuard.on('gap', (e) => this.#emitter.emit('gap', e));
    this.#feedGuard.on('revised', (e) => this.#emitter.emit('revised', e));
    this.#feedGuard.on('backfilled', (e) => {
      this.#bands.push({ from: e.from, to: e.to, count: e.count, createdAt: Date.now() });
      this.#emitter.emit('backfilled', e);
    });
    this.#feedGuard.on('stats', (e) => this.#emitter.emit('stats', e));
  }

  setSeries(info: { symbol: string; name?: string }): void {
    const changed = info.symbol !== this.#symbol;
    this.#symbol = info.symbol;
    this.#seriesName = info.name;
    if (changed) {
      this.#bands = [];
      this.#activeRange = null;
      this.#pinnedRanges = [];
      this.#lastTickAt = 0;
      this.#crosshairPos = null;
      this.#feedGuard.reset(info.symbol);
      this.#aggregator.rebuildAll();
      this.#emitViewChange();
    } else {
      this.#feedGuard.setSymbol(info.symbol);
    }
  }

  getSeries(): { symbol: string; name?: string } {
    return { symbol: this.#symbol ?? '', name: this.#seriesName };
  }

  setTheme(theme: ThemeMode): void {
    this.#theme = theme;
  }

  setShowDataQuality(enabled: boolean): void {
    this.#showDataQuality = enabled;
  }

  getShowDataQuality(): boolean {
    return this.#showDataQuality;
  }

  getTheme(): ThemeMode {
    return this.#theme;
  }

  setConnectionState(state: ConnectionState): void {
    this.#connectionState = state;
  }

  getConnectionState(): ConnectionState {
    return this.#connectionState;
  }

  getTimeframe(): string {
    return this.#timeframe;
  }

  getNewSinceDetached(): number {
    return this.#timeScale.newSinceDetached;
  }

  isStale(now = Date.now()): boolean {
    if (this.#lastTickAt === 0) return false;
    return now - this.#lastTickAt > this.#staleAfterMs;
  }

  setHistory(bars: Bar[]): void {
    this.#bands = [];
    this.#activeRange = null;
    this.#pinnedRanges = [];
    this.#feedGuard.setHistory(bars);
    this.#aggregator.rebuildAll();

    const store = this.#activeStore();
    if (store.length > 0) {
      const lastL = this.#timeScale.timeToL(store.timeAt(store.length - 1));
      this.#timeScale.scrollToLive(lastL);
    }
    this.#emitViewChange();
  }

  pushTick(tick: Tick, now = Date.now()): void {
    const activeBefore = this.#activeStore();
    const prevLen = activeBefore.length;

    const mut = this.#feedGuard.pushTick(tick);
    if (!mut) return;

    this.#lastTickAt = now;
    this.#aggregator.onBaseUpdate(mut.fromTime, mut.toTime);

    const activeAfter = this.#activeStore();
    if (activeAfter.length > prevLen) {
      const lastL = this.#timeScale.timeToL(activeAfter.timeAt(activeAfter.length - 1));
      this.#timeScale.onBarAppended(lastL);
    }
    this.#refreshLiveRanges();
  }

  pushBar(bar: Bar, now = Date.now()): void {
    const activeBefore = this.#activeStore();
    const prevLen = activeBefore.length;

    const mut = this.#feedGuard.pushBar(bar);
    if (!mut) return;

    this.#lastTickAt = now;
    this.#aggregator.onBaseUpdate(mut.fromTime, mut.toTime);

    const activeAfter = this.#activeStore();
    if (activeAfter.length > prevLen) {
      const lastL = this.#timeScale.timeToL(activeAfter.timeAt(activeAfter.length - 1));
      this.#timeScale.onBarAppended(lastL);
    }
    this.#refreshLiveRanges();
  }

  mergeHistory(bars: Bar[]): void {
    const mut = this.#feedGuard.mergeHistory(bars);
    if (!mut) return;
    this.#aggregator.onBaseUpdate(mut.fromTime, mut.toTime);
    this.#refreshLiveRanges();
  }

  setTimeframe(tf: string): void {
    if (tf === this.#timeframe) return;
    const newTfMs = parseTimeframe(tf);
    this.#timeframe = tf;
    const store = this.#aggregator.getStore(tf);
    const firstTime = store.length > 0 ? store.timeAt(0) : undefined;
    const lastTime = store.length > 0 ? store.timeAt(store.length - 1) : undefined;
    this.#timeScale.switchTimeframe(newTfMs, lastTime, firstTime);
    this.#refreshRangeVolatilityTf();
    this.#emitViewChange();
  }

  resize(width: number, height: number): void {
    this.#width = Math.max(1, width);
    this.#height = Math.max(1, height);
    const plot = this.#computePlotRect(this.#width, this.#height);
    this.#timeScale.resize(plot.x, plot.w);
    this.#priceScale.setPlotBounds(plot.y, plot.h);
    this.#emitViewChange();
  }

  pan(dx: number): void {
    const store = this.#activeStore();
    if (store.length > 0) {
      const firstL = this.#timeScale.timeToL(store.timeAt(0));
      const lastL = this.#timeScale.timeToL(store.timeAt(store.length - 1));
      this.#timeScale.pan(dx, firstL, lastL);
    } else {
      this.#timeScale.pan(dx);
    }
    this.#emitViewChange();
  }

  zoomAt(anchorX: number, factor: number): void {
    const store = this.#activeStore();
    if (store.length > 0) {
      const firstL = this.#timeScale.timeToL(store.timeAt(0));
      const lastL = this.#timeScale.timeToL(store.timeAt(store.length - 1));
      this.#timeScale.zoomAt(anchorX, factor, firstL, lastL);
    } else {
      this.#timeScale.zoomAt(anchorX, factor);
    }
    this.#emitViewChange();
  }

  scrollToLive(): void {
    const store = this.#activeStore();
    if (store.length === 0) return;
    const lastL = this.#timeScale.timeToL(store.timeAt(store.length - 1));
    this.#timeScale.scrollToLive(lastL);
    this.#emitViewChange();
  }

  fitAll(): void {
    const store = this.#activeStore();
    if (store.length === 0) return;
    const firstL = this.#timeScale.timeToL(store.timeAt(0));
    const lastL = this.#timeScale.timeToL(store.timeAt(store.length - 1));
    this.#timeScale.fitAll(firstL, lastL);
    this.#emitViewChange();
  }

  setPercentAnchor(anchorClose: number | null): void {
    this.#priceScale.setPercentAnchor(anchorClose);
  }

  setCrosshair(x: number, y: number): void {
    this.#crosshairPos = { x, y };
  }

  clearCrosshair(): void {
    this.#crosshairPos = null;
    this.#emitter.emit('crosshair', null);
  }

  setRangeByPixels(x0: number, x1: number, finalize = false): RangeStats | null {
    const tfMs = this.#timeScale.tfMs;
    const t0 = this.#timeScale.L(x0) * tfMs;
    const t1 = this.#timeScale.L(x1) * tfMs;
    let fromTime = Math.min(t0, t1);
    let toTime = Math.max(t0, t1);

    const lastBaseTime =
      this.#baseStore.length > 0 ? this.#baseStore.timeAt(this.#baseStore.length - 1) : -Infinity;
    const liveEdge = this.#baseStore.length > 0 && toTime >= lastBaseTime;
    if (liveEdge) {
      toTime = lastBaseTime;
      if (fromTime > toTime) fromTime = toTime;
    }

    const stats = computeRangeStats(
      this.#baseStore,
      this.#feedGuard.getGaps(),
      fromTime,
      toTime,
      this.#baseInterval,
      tfMs,
    );
    const id = this.#activeRange ? this.#activeRange.id : this.#nextRangeId++;

    this.#activeRange = {
      id,
      fromTime,
      toTime,
      pinned: false,
      liveEdge,
      stats,
    };

    if (finalize) {
      this.#emitter.emit('rangeSelect', { ...stats });
    }
    return { ...stats };
  }

  updateRangeEdgeByPixels(
    id: number,
    edge: 'left' | 'right',
    x: number,
    finalize = false,
  ): RangeStats | null {
    const target = this.#findRange(id);
    if (!target) return null;

    const tfMs = this.#timeScale.tfMs;
    const t = this.#timeScale.L(x) * tfMs;
    let nextFrom = edge === 'left' ? Math.min(t, target.toTime) : Math.min(target.fromTime, t);
    let nextTo = edge === 'left' ? Math.max(t, target.toTime) : Math.max(target.fromTime, t);

    const lastBaseTime =
      this.#baseStore.length > 0 ? this.#baseStore.timeAt(this.#baseStore.length - 1) : -Infinity;
    const liveEdge = this.#baseStore.length > 0 && nextTo >= lastBaseTime;
    if (liveEdge) {
      nextTo = lastBaseTime;
      if (nextFrom > nextTo) nextFrom = nextTo;
    }

    target.fromTime = nextFrom;
    target.toTime = nextTo;
    target.liveEdge = liveEdge;
    target.stats = computeRangeStats(
      this.#baseStore,
      this.#feedGuard.getGaps(),
      nextFrom,
      nextTo,
      this.#baseInterval,
      tfMs,
    );

    if (finalize) {
      this.#emitter.emit('rangeSelect', { ...target.stats });
    }
    return { ...target.stats };
  }

  pinRange(id?: number): boolean {
    if (id !== undefined) {
      const pinnedIdx = this.#pinnedRanges.findIndex((r) => r.id === id);
      if (pinnedIdx >= 0) return true;
      if (!this.#activeRange || this.#activeRange.id !== id) return false;
    }
    if (!this.#activeRange) return false;

    if (this.#pinnedRanges.length >= MAX_PINNED_RANGES) {
      this.#pinnedRanges.shift();
    }
    const pinned: StoredRange = { ...this.#activeRange, pinned: true };
    this.#pinnedRanges.push(pinned);
    this.#activeRange = null;
    this.#emitter.emit('rangeSelect', { ...pinned.stats });
    return true;
  }

  removeRange(id: number): void {
    if (this.#activeRange && this.#activeRange.id === id) {
      this.#activeRange = null;
      this.#emitter.emit('rangeSelect', null);
      return;
    }
    const idx = this.#pinnedRanges.findIndex((r) => r.id === id);
    if (idx >= 0) {
      this.#pinnedRanges.splice(idx, 1);
    }
  }

  clearRanges(): void {
    if (this.#activeRange) {
      this.#activeRange = null;
      this.#emitter.emit('rangeSelect', null);
    }
  }

  getRanges(): RangeStats[] {
    const out = this.#pinnedRanges.map((r) => ({ ...r.stats }));
    if (this.#activeRange) out.push({ ...this.#activeRange.stats });
    return out;
  }

  getStats(): FeedStats {
    return this.#feedGuard.getStats();
  }

  getVisibleRange(): { from: number; to: number } {
    const { fromL, toL } = this.#timeScale.visibleLogicalRange();
    return {
      from: this.#timeScale.lToTime(fromL),
      to: this.#timeScale.lToTime(toL),
    };
  }

  on<K extends keyof ChartModelEvents>(
    event: K,
    cb: Listener<ChartModelEvents[K]>,
  ): Unsubscribe {
    return this.#emitter.on(event, cb);
  }

  listenerCount<K extends keyof ChartModelEvents>(event?: K): number {
    return this.#emitter.listenerCount(event) + this.#feedGuard.listenerCount();
  }

  buildBaseScene(
    width = this.#width,
    height = this.#height,
    measureText: MeasureTextFn = DEFAULT_MEASURE_TEXT,
    now = Date.now(),
    wallNow = Date.now(),
  ): BaseScene {
    this.#width = Math.max(1, width);
    this.#height = Math.max(1, height);

    const store = this.#activeStore();
    const tfMs = this.#timeScale.tfMs;

    let plot = this.#computePlotRect(this.#width, this.#height);
    this.#timeScale.setPlotBounds(plot.x, plot.w);
    this.#priceScale.setPlotBounds(plot.y, plot.h);

    const { startIdx, endIdx, fromTime, toTime } = this.#visibleIndexRange(store);

    // 1. Autoscale over ONLY visible bars
    let minLow = Infinity;
    let maxHigh = -Infinity;
    let maxVol = 0;

    for (let i = startIdx; i <= endIdx; i++) {
      const l = store.lowAt(i);
      const h = store.highAt(i);
      const v = store.volumeAt(i);
      if (l < minLow) minLow = l;
      if (h > maxHigh) maxHigh = h;
      if (v > maxVol) maxVol = v;
    }

    this.#priceScale.autoscale(minLow, maxHigh, maxVol);
    const { labels: priceLabels, decimals } = this.#priceScale.buildPriceLabels();
    this.#lastDecimals = decimals;

    // 2. Label-width hysteresis; if axisWidth changed, adjust plot width
    const prevAxisW = this.#priceScale.axisWidth;
    const nextAxisW = this.#priceScale.updateAxisWidth(
      priceLabels.map((l) => l.text),
      measureText,
      now,
    );
    if (nextAxisW !== prevAxisW) {
      plot = this.#computePlotRect(this.#width, this.#height);
      this.#timeScale.setPlotBounds(plot.x, plot.w);
    }

    const timeLabels = buildTimeTicks(this.#timeScale, this.#timezoneOffsetMin);
    const grid = {
      h: priceLabels.map((l) => l.y),
      v: timeLabels.map((l) => l.x),
    };

    const spacing = this.#timeScale.spacing;
    const visibleCount = endIdx >= startIdx ? endIdx - startIdx + 1 : 0;
    const markers: MarkerView[] = [];

    let candles: Float32Array;
    let volumes: Float32Array;
    let lodLines: Float32Array | undefined;

    if (visibleCount === 0) {
      candles = new Float32Array(0);
      volumes = new Float32Array(0);
    } else if (spacing < 2) {
      // LOD: collapse bars per integer pixel column into min/max lines
      candles = new Float32Array(0);
      const colHighs = new Map<number, { high: number; low: number; vol: number }>();

      for (let i = startIdx; i <= endIdx; i++) {
        const px = Math.round(this.#timeScale.x(store.timeAt(i) / tfMs));
        const h = store.highAt(i);
        const l = store.lowAt(i);
        const v = store.volumeAt(i);
        const existing = colHighs.get(px);
        if (!existing) {
          colHighs.set(px, { high: h, low: l, vol: v });
        } else {
          if (h > existing.high) existing.high = h;
          if (l < existing.low) existing.low = l;
          if (v > existing.vol) existing.vol = v;
        }
      }

      lodLines = new Float32Array(colHighs.size * 3);
      volumes = new Float32Array(colHighs.size * 3);
      let k = 0;
      for (const [px, col] of colHighs.entries()) {
        lodLines[k * 3] = px;
        lodLines[k * 3 + 1] = this.#priceScale.y(col.high);
        lodLines[k * 3 + 2] = this.#priceScale.y(col.low);

        volumes[k * 3] = px;
        volumes[k * 3 + 1] = 1;
        volumes[k * 3 + 2] = this.#priceScale.volumeY(col.vol);
        k++;
      }
    } else {
      const bodyW = Math.max(1, Math.min(spacing * 0.7, spacing - 2));
      candles = new Float32Array(visibleCount * 7);
      volumes = new Float32Array(visibleCount * 3);

      for (let i = startIdx; i <= endIdx; i++) {
        const out = i - startIdx;
        const x = this.#timeScale.x(store.timeAt(i) / tfMs);
        const o = store.openAt(i);
        const h = store.highAt(i);
        const l = store.lowAt(i);
        const c = store.closeAt(i);
        const v = store.volumeAt(i);
        const flags = store.flagsAt(i);

        const yOpen = this.#priceScale.y(o);
        const yClose = this.#priceScale.y(c);
        const yHigh = this.#priceScale.y(h);
        const yLow = this.#priceScale.y(l);
        const isUp = c >= o ? 1 : 0;

        const base7 = out * 7;
        candles[base7] = x;
        candles[base7 + 1] = bodyW;
        candles[base7 + 2] = yOpen;
        candles[base7 + 3] = yClose;
        candles[base7 + 4] = yHigh;
        candles[base7 + 5] = yLow;
        candles[base7 + 6] = (flags << 1) | isUp;

        const base3 = out * 3;
        volumes[base3] = x;
        volumes[base3 + 1] = bodyW;
        volumes[base3 + 2] = this.#priceScale.volumeY(v);

        if (this.#showDataQuality && (flags & Provenance.REVISED) !== 0) {
          markers.push({ x, y: yHigh - 6, kind: 'revised' });
        }
      }
    }

    const gaps = this.#showDataQuality
      ? this.#buildVisibleGaps(store, startIdx, endIdx, fromTime, toTime, tfMs)
      : [];
    const bands = this.#showDataQuality
      ? this.#buildVisibleBands(fromTime, toTime, tfMs, wallNow)
      : [];

    let lastPrice: BaseScene['lastPrice'];
    if (store.length > 0) {
      const lastIdx = store.length - 1;
      const open = store.openAt(lastIdx);
      const close = store.closeAt(lastIdx);
      const lastBarTime = store.timeAt(lastIdx);
      lastPrice = {
        y: this.#priceScale.y(close),
        text: this.#priceScale.formatValue(close, decimals),
        stale: this.isStale(now),
        countdown: formatCountdown(lastBarTime + tfMs - wallNow),
        isUp: close >= open,
      };
    }

    const feedHealth = this.#showDataQuality ? this.#buildFeedHealth(now) : undefined;

    return {
      width: this.#width,
      height: this.#height,
      plot,
      theme: this.#theme,
      grid,
      candles,
      volumes,
      lodLines,
      gaps,
      bands,
      markers,
      priceLabels,
      timeLabels,
      lastPrice,
      feedHealth,
      showDataQuality: this.#showDataQuality,
      newSinceDetached: this.#timeScale.newSinceDetached,
      followLive: this.#timeScale.followLive,
    };
  }

  buildOverlayScene(width = this.#width, height = this.#height): OverlayScene {
    const plot = this.#computePlotRect(width, height);
    const store = this.#activeStore();
    const tfMs = this.#timeScale.tfMs;
    const decimals = this.#lastDecimals;

    let crosshair: CrosshairView | undefined;
    let legend: LegendView | undefined;

    if (this.#crosshairPos && store.length > 0) {
      const { x, y } = this.#crosshairPos;
      if (x >= plot.x && x <= plot.x + plot.w && y >= plot.y && y <= plot.y + plot.h) {
        const l = this.#timeScale.L(x);
        const t = l * tfMs;
        const snappedIdx = this.#nearestBarIndex(store, t);
        const snappedBar = store.getBar(snappedIdx);
        const snappedX = this.#timeScale.x(snappedBar.time / tfMs);
        const priceAtCursor = this.#priceScale.priceAtY(y);

        crosshair = {
          x: snappedX,
          y,
          priceText: this.#priceScale.formatValue(priceAtCursor, decimals),
          timeText: formatFullTime(snappedBar.time, this.#timezoneOffsetMin),
        };
        legend = this.#buildLegend(
          snappedBar,
          store.flagsAt(snappedIdx),
          store.lateCountAt(snappedIdx),
          decimals,
        );
      }
    } else if (store.length > 0) {
      const lastIdx = store.length - 1;
      legend = this.#buildLegend(
        store.getBar(lastIdx),
        store.flagsAt(lastIdx),
        store.lateCountAt(lastIdx),
        decimals,
      );
    }

    const ranges: RangeView[] = [];
    for (let i = 0; i < this.#pinnedRanges.length; i++) {
      ranges.push(this.#toRangeView(this.#pinnedRanges[i], tfMs));
    }
    if (this.#activeRange) {
      ranges.push(this.#toRangeView(this.#activeRange, tfMs));
    }

    return {
      width,
      height,
      plot,
      theme: this.#theme,
      crosshair,
      legend,
      ranges,
    };
  }

  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;
    this.#emitter.clear();
    this.#feedGuard.clearListeners();
    this.#baseStore.clear();
    this.#bands = [];
    this.#activeRange = null;
    this.#pinnedRanges = [];
  }

  #findRange(id: number): StoredRange | null {
    if (this.#activeRange && this.#activeRange.id === id) return this.#activeRange;
    for (let i = 0; i < this.#pinnedRanges.length; i++) {
      if (this.#pinnedRanges[i].id === id) return this.#pinnedRanges[i];
    }
    return null;
  }

  #refreshLiveRanges(): void {
    if (this.#baseStore.length === 0) return;
    const lastBaseTime = this.#baseStore.timeAt(this.#baseStore.length - 1);
    const tfMs = this.#timeScale.tfMs;
    const gaps = this.#feedGuard.getGaps();

    const updateIfLive = (r: StoredRange | null) => {
      if (!r || !r.liveEdge) return;
      if (lastBaseTime > r.toTime) {
        r.toTime = lastBaseTime;
      }
      r.stats = computeRangeStats(
        this.#baseStore,
        gaps,
        r.fromTime,
        r.toTime,
        this.#baseInterval,
        tfMs,
      );
    };

    updateIfLive(this.#activeRange);
    for (let i = 0; i < this.#pinnedRanges.length; i++) {
      updateIfLive(this.#pinnedRanges[i]);
    }
  }

  #refreshRangeVolatilityTf(): void {
    const tfRatio = this.#baseInterval > 0 ? Math.max(1, this.#timeScale.tfMs / this.#baseInterval) : 1;
    const scale = Math.sqrt(tfRatio);
    if (this.#activeRange) {
      this.#activeRange.stats.volatilityTf = this.#activeRange.stats.volatility * scale;
    }
    for (let i = 0; i < this.#pinnedRanges.length; i++) {
      this.#pinnedRanges[i].stats.volatilityTf = this.#pinnedRanges[i].stats.volatility * scale;
    }
  }

  #toRangeView(r: StoredRange, tfMs: number): RangeView {
    const x0 = this.#timeScale.x(r.fromTime / tfMs);
    const x1 = this.#timeScale.x(r.toTime / tfMs);
    const s = r.stats;
    return {
      id: r.id,
      x0: Math.min(x0, x1),
      x1: Math.max(x0, x1),
      fromTime: r.fromTime,
      toTime: r.toTime,
      pinned: r.pinned,
      liveEdge: r.liveEdge,
      deltaAbs: s.deltaAbs,
      deltaPct: s.deltaPct,
      high: s.high,
      low: s.low,
      maxDrawdownPct: s.maxDrawdownPct,
      maxRunupPct: s.maxRunupPct,
      volatility: s.volatility,
      volatilityTf: s.volatilityTf,
      vwap: s.vwap,
      totalVolume: s.totalVolume,
      bars: s.bars,
      gaps: s.gaps,
      revisedBars: s.revisedBars,
      backfilledBars: s.backfilledBars,
    };
  }

  #activeStore(): SeriesStore {
    return this.#aggregator.getStore(this.#timeframe);
  }

  #computePlotRect(width: number, height: number): PlotRect {
    return {
      x: PLOT_PADDING_LEFT,
      y: PLOT_PADDING_TOP,
      w: Math.max(1, width - PLOT_PADDING_LEFT - this.#priceScale.axisWidth),
      h: Math.max(1, height - PLOT_PADDING_TOP - TIME_AXIS_HEIGHT),
    };
  }

  #visibleIndexRange(store: SeriesStore): {
    startIdx: number;
    endIdx: number;
    fromTime: number;
    toTime: number;
  } {
    const { fromL, toL } = this.#timeScale.visibleLogicalRange();
    const fromTime = this.#timeScale.lToTime(fromL);
    const toTime = this.#timeScale.lToTime(toL);

    if (store.length === 0) {
      return { startIdx: 0, endIdx: -1, fromTime, toTime };
    }

    const rawStart = store.indexOf(fromTime);
    const startIdx = rawStart >= 0 ? rawStart : -rawStart - 1;
    const rawEnd = store.indexOf(toTime);
    const endIdx = rawEnd >= 0 ? rawEnd : Math.min(store.length - 1, -rawEnd - 1);

    return { startIdx, endIdx, fromTime, toTime };
  }

  #nearestBarIndex(store: SeriesStore, targetTime: number): number {
    const raw = store.indexOf(targetTime);
    if (raw >= 0) return raw;
    const ins = -raw - 1;
    if (ins <= 0) return 0;
    if (ins >= store.length) return store.length - 1;
    const dPrev = Math.abs(targetTime - store.timeAt(ins - 1));
    const dNext = Math.abs(store.timeAt(ins) - targetTime);
    return dPrev <= dNext ? ins - 1 : ins;
  }

  #buildLegend(bar: Bar, flags: number, lateCount: number, decimals: number): LegendView {
    return {
      symbol: this.#symbol ?? '',
      timeframe: this.#timeframe,
      timeText: formatFullTime(bar.time, this.#timezoneOffsetMin),
      open: this.#priceScale.formatValue(bar.open, decimals),
      high: this.#priceScale.formatValue(bar.high, decimals),
      low: this.#priceScale.formatValue(bar.low, decimals),
      close: this.#priceScale.formatValue(bar.close, decimals),
      volume: bar.volume.toFixed(2),
      provenanceText: this.#showDataQuality ? formatProvenance(flags, lateCount) : '',
      isUp: bar.close >= bar.open,
    };
  }

  #buildVisibleGaps(
    store: SeriesStore,
    startIdx: number,
    endIdx: number,
    fromTime: number,
    toTime: number,
    tfMs: number,
  ): GapView[] {
    const gaps: GapView[] = [];
    if (tfMs === this.#baseInterval) {
      const allGaps = this.#feedGuard.getGaps();
      for (let i = 0; i < allGaps.length; i++) {
        const g = allGaps[i];
        if (g.to < fromTime || g.from > toTime) continue;
        const x0 = this.#timeScale.x((g.from - 0.5 * tfMs) / tfMs);
        const x1 = this.#timeScale.x((g.to + 0.5 * tfMs) / tfMs);
        gaps.push({ x0, x1, label: formatGapDuration(g.to - g.from + tfMs) });
      }
      return gaps;
    }

    for (let i = Math.max(1, startIdx); i <= endIdx; i++) {
      const prev = store.timeAt(i - 1);
      const curr = store.timeAt(i);
      if (curr - prev > tfMs) {
        const gapFrom = prev + tfMs;
        const gapTo = curr - tfMs;
        const x0 = this.#timeScale.x((gapFrom - 0.5 * tfMs) / tfMs);
        const x1 = this.#timeScale.x((gapTo + 0.5 * tfMs) / tfMs);
        gaps.push({ x0, x1, label: formatGapDuration(gapTo - gapFrom + tfMs) });
      }
    }
    return gaps;
  }

  #buildVisibleBands(fromTime: number, toTime: number, tfMs: number, wallNow: number): BandView[] {
    const bands: BandView[] = [];
    for (let i = 0; i < this.#bands.length; i++) {
      const b = this.#bands[i];
      if (b.to < fromTime || b.from > toTime) continue;
      const x0 = this.#timeScale.x((b.from - 0.5 * tfMs) / tfMs);
      const x1 = this.#timeScale.x((b.to + 0.5 * tfMs) / tfMs);
      bands.push({
        x0,
        x1,
        label: `reconnected · ${b.count} bars backfilled`,
        faded: wallNow - b.createdAt >= 30_000,
      });
    }
    return bands;
  }

  #buildFeedHealth(now: number): FeedHealthView {
    if (this.#connectionState === 'reconnecting' || this.#connectionState === 'disconnected') {
      return { status: 'reconnecting', label: '○ Reconnecting' };
    }
    if (this.isStale(now)) {
      const staleSec = Math.max(1, Math.floor((now - this.#lastTickAt) / 1000));
      return { status: 'stale', label: `◐ Stale ${staleSec}s` };
    }
    return { status: 'live', label: '● Live' };
  }

  #emitViewChange(): void {
    const range = this.getVisibleRange();
    this.#emitter.emit('viewChange', {
      from: range.from,
      to: range.to,
      timeframe: this.#timeframe,
    });
  }
}

function formatProvenance(flags: number, lateCount: number): string {
  const parts: string[] = [];
  if (flags & Provenance.LIVE) parts.push('live');
  if (flags & Provenance.HISTORY) parts.push('history');
  if (flags & Provenance.BACKFILLED) parts.push('backfilled');
  if (flags & Provenance.REVISED) {
    parts.push(
      lateCount > 0
        ? `revised by ${lateCount} late tick${lateCount === 1 ? '' : 's'}`
        : 'revised by late ticks',
    );
  }
  return parts.length > 0 ? parts.join(' · ') : 'unknown';
}

function formatGapDuration(ms: number): string {
  const mins = Math.round(ms / 60_000);
  if (mins < 60) return `no data · ${mins}m`;
  const hrs = Math.round(mins / 60);
  return `no data · ${hrs}h`;
}

function formatCountdown(remainingMs: number): string {
  if (remainingMs <= 0) return '00:00';
  const totalSec = Math.ceil(remainingMs / 1000);
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hours > 0) {
    return `${hours}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}
