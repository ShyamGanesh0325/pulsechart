// Public web entry point: createChart(), DOM lifecycle, ResizeObserver, and destroy().

import { ChartModel, type ChartModelEvents } from '../../core/chart-model';
import type { Listener, Unsubscribe } from '../../core/emitter';
import type { ThemeMode } from '../../core/scene';
import type { Bar, ConnectionState, FeedStats, Tick } from '../../core/types';
import { CanvasRenderer } from '../../render/canvas/canvas-renderer';
import { attachGestures } from './gestures';
import { RenderScheduler, type FrameCounts, type RenderLayer } from './scheduler';

export interface ChartOptions {
  theme?: ThemeMode;
  baseInterval?: number;
  timeframes?: string[];
  maxBars?: number;
  timezoneOffsetMin?: number;
  pricePrecision?: number;
  staleAfterMs?: number;
  showDataQuality?: boolean;
}

export interface ChartApi {
  setSeries(info: { symbol: string; name?: string }): void;
  setHistory(bars: Bar[]): void;
  pushTick(tick: Tick): void;
  pushBar(bar: Bar): void;
  mergeHistory(bars: Bar[]): void;
  setConnectionState(state: ConnectionState): void;
  setTimeframe(tf: string): void;
  setTheme(theme: ThemeMode): void;
  setShowDataQuality(enabled: boolean): void;
  resize(w?: number, h?: number): void;
  scrollToLive(): void;
  fitAll(): void;
  on<K extends keyof ChartModelEvents>(
    event: K,
    cb: Listener<ChartModelEvents[K]>,
  ): Unsubscribe;
  getStats(): FeedStats;
  getVisibleRange(): { from: number; to: number };
  getFrameCounts(): FrameCounts;
  destroy(): void;
}

export interface ActiveResourcesSnapshot {
  listeners: number;
  timers: number;
  rafs: number;
  observers: number;
  total: number;
}

const activeResources = {
  listeners: 0,
  timers: 0,
  rafs: 0,
  observers: 0,
};

export function __debugActiveResources(): ActiveResourcesSnapshot {
  return {
    ...activeResources,
    total:
      activeResources.listeners +
      activeResources.timers +
      activeResources.rafs +
      activeResources.observers,
  };
}

export function createChart(container: HTMLElement, options: ChartOptions = {}): ChartApi {
  let destroyed = false;
  const disposers: Array<() => void> = [];

  const addListener = <T extends EventTarget>(
    target: T,
    type: string,
    listener: EventListenerOrEventListenerObject,
    opts?: AddEventListenerOptions | boolean,
  ): (() => void) => {
    target.addEventListener(type, listener, opts);
    activeResources.listeners++;
    let removed = false;
    const dispose = () => {
      if (removed) return;
      removed = true;
      target.removeEventListener(type, listener, opts);
      activeResources.listeners--;
    };
    disposers.push(dispose);
    return dispose;
  };

  const trackTimeout = (cb: () => void, ms: number): (() => void) => {
    activeResources.timers++;
    let cleared = false;
    const id = window.setTimeout(() => {
      if (!cleared) {
        cleared = true;
        activeResources.timers--;
      }
      cb();
    }, ms);
    const dispose = () => {
      if (cleared) return;
      cleared = true;
      window.clearTimeout(id);
      activeResources.timers--;
    };
    disposers.push(dispose);
    return dispose;
  };

  const trackInterval = (cb: () => void, ms: number): (() => void) => {
    activeResources.timers++;
    let cleared = false;
    const id = window.setInterval(cb, ms);
    const dispose = () => {
      if (cleared) return;
      cleared = true;
      window.clearInterval(id);
      activeResources.timers--;
    };
    disposers.push(dispose);
    return dispose;
  };

  // Wrapper + stacked canvases + "Live (+N)" button
  const wrapper = document.createElement('div');
  wrapper.tabIndex = 0;
  wrapper.style.position = 'relative';
  wrapper.style.width = '100%';
  wrapper.style.height = '100%';
  wrapper.style.overflow = 'hidden';
  wrapper.style.outline = 'none';
  wrapper.style.userSelect = 'none';
  wrapper.style.webkitUserSelect = 'none';

  const baseCanvas = document.createElement('canvas');
  baseCanvas.style.position = 'absolute';
  baseCanvas.style.inset = '0';
  baseCanvas.style.width = '100%';
  baseCanvas.style.height = '100%';
  baseCanvas.style.display = 'block';
  baseCanvas.style.touchAction = 'none';

  const overlayCanvas = document.createElement('canvas');
  overlayCanvas.style.position = 'absolute';
  overlayCanvas.style.inset = '0';
  overlayCanvas.style.width = '100%';
  overlayCanvas.style.height = '100%';
  overlayCanvas.style.display = 'block';
  overlayCanvas.style.touchAction = 'none';

  const liveBtn = document.createElement('button');
  liveBtn.type = 'button';
  liveBtn.textContent = '⇥ Live';
  liveBtn.style.position = 'absolute';
  liveBtn.style.right = '68px';
  liveBtn.style.bottom = '36px';
  liveBtn.style.display = 'none';
  liveBtn.style.padding = '4px 10px';
  liveBtn.style.fontSize = '11px';
  liveBtn.style.fontFamily = 'ui-monospace, SFMono-Regular, Menlo, monospace';
  liveBtn.style.borderRadius = '4px';
  liveBtn.style.border = '1px solid rgba(255,255,255,0.2)';
  liveBtn.style.background = '#1f2937';
  liveBtn.style.color = '#f9fafb';
  liveBtn.style.cursor = 'pointer';

  wrapper.appendChild(baseCanvas);
  wrapper.appendChild(overlayCanvas);
  wrapper.appendChild(liveBtn);
  container.appendChild(wrapper);

  let model: ChartModel | null = new ChartModel(options);
  let renderer: CanvasRenderer | null = new CanvasRenderer(baseCanvas, overlayCanvas);

  let cssW = container.clientWidth;
  let cssH = container.clientHeight;
  let dpr = window.devicePixelRatio || 1;
  let draftRangeX: { x0: number; x1: number } | null = null;

  const scheduler = new RenderScheduler(
    (doBase, doOverlay) => {
      if (destroyed || !model || !renderer) return;
      if (cssW <= 0 || cssH <= 0) return;

      renderer.setSize(cssW, cssH, dpr);

      if (doBase) {
        const baseScene = model.buildBaseScene(
          cssW,
          cssH,
          renderer.measureText,
          performance.now(),
          Date.now(),
        );
        renderer.paintBase(baseScene);

        if (baseScene.followLive) {
          liveBtn.style.display = 'none';
        } else {
          liveBtn.style.display = 'block';
          liveBtn.textContent =
            baseScene.newSinceDetached > 0
              ? `⇥ Live (+${baseScene.newSinceDetached})`
              : '⇥ Live';
        }
      }

      if (doOverlay) {
        const overlayScene = model.buildOverlayScene(cssW, cssH);
        if (draftRangeX) {
          overlayScene.ranges.push({
            x0: draftRangeX.x0,
            x1: draftRangeX.x1,
            fromTime: 0,
            toTime: 0,
            pinned: false,
            deltaAbs: 0,
            deltaPct: 0,
            high: 0,
            low: 0,
            maxDrawdownPct: 0,
            maxRunupPct: 0,
            volatility: 0,
            vwap: 0,
            totalVolume: 0,
            bars: 0,
            gaps: 0,
            revisedBars: 0,
            backfilledBars: 0,
          });
        }
        renderer.paintOverlay(overlayScene);
      }
    },
    (delta) => {
      activeResources.rafs += delta;
    },
  );

  const invalidate = (layer: RenderLayer) => {
    if (destroyed) return;
    scheduler.invalidate(layer);
  };

  addListener(liveBtn, 'click', () => {
    if (destroyed || !model) return;
    model.scrollToLive();
    invalidate('base');
    invalidate('overlay');
  });

  // Gestures
  const cleanupGestures = attachGestures(wrapper, overlayCanvas, model, invalidate, {
    addListener,
    setTimeout: trackTimeout,
    onRangePreview: (x0, x1) => {
      draftRangeX = x0 !== null && x1 !== null ? { x0, x1 } : null;
    },
  });
  disposers.push(cleanupGestures);

  // ResizeObserver
  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver((entries) => {
      if (destroyed || !model) return;
      const entry = entries[0];
      if (!entry) return;
      const w = Math.floor(entry.contentRect.width);
      const h = Math.floor(entry.contentRect.height);
      cssW = w;
      cssH = h;
      if (w > 0 && h > 0) {
        model.resize(w, h);
        invalidate('base');
        invalidate('overlay');
      }
    });
    ro.observe(container);
    activeResources.observers++;
    disposers.push(() => {
      ro.disconnect();
      activeResources.observers--;
    });
  }

  // matchMedia DPR listener
  let disposeMql: (() => void) | null = null;
  const watchDpr = () => {
    if (disposeMql) {
      disposeMql();
      disposeMql = null;
    }
    if (typeof window.matchMedia !== 'function') return;
    const mql = window.matchMedia(`(resolution: ${window.devicePixelRatio || 1}dppx)`);
    const onDprChange = () => {
      if (destroyed) return;
      dpr = window.devicePixelRatio || 1;
      watchDpr();
      invalidate('base');
      invalidate('overlay');
    };
    disposeMql = addListener(mql, 'change', onDprChange);
  };
  watchDpr();

  // 1s stale check & countdown timer
  trackInterval(() => {
    if (destroyed) return;
    invalidate('base');
  }, 1000);

  if (cssW > 0 && cssH > 0) {
    model.resize(cssW, cssH);
    invalidate('base');
    invalidate('overlay');
  }

  const warnIfDestroyed = (method: string): boolean => {
    if (!destroyed) return false;
    const isDev = (import.meta as unknown as { env?: { DEV?: boolean } }).env?.DEV;
    if (isDev) {
      console.warn(`PulseChart: "${method}" called after destroy()`);
    }
    return true;
  };

  return {
    setSeries(info) {
      if (warnIfDestroyed('setSeries') || !model) return;
      model.setSeries({ ...info });
      invalidate('overlay');
    },
    setHistory(bars) {
      if (warnIfDestroyed('setHistory') || !model) return;
      model.setHistory(bars.map((b) => ({ ...b })));
      invalidate('base');
      invalidate('overlay');
    },
    pushTick(tick) {
      if (warnIfDestroyed('pushTick') || !model) return;
      model.pushTick({ ...tick }, performance.now());
      invalidate('base');
      invalidate('overlay');
    },
    pushBar(bar) {
      if (warnIfDestroyed('pushBar') || !model) return;
      model.pushBar({ ...bar }, performance.now());
      invalidate('base');
      invalidate('overlay');
    },
    mergeHistory(bars) {
      if (warnIfDestroyed('mergeHistory') || !model) return;
      model.mergeHistory(bars.map((b) => ({ ...b })));
      invalidate('base');
      invalidate('overlay');
    },
    setConnectionState(state) {
      if (warnIfDestroyed('setConnectionState') || !model) return;
      model.setConnectionState(state);
      invalidate('base');
    },
    setTimeframe(tf) {
      if (warnIfDestroyed('setTimeframe') || !model) return;
      model.setTimeframe(tf);
      invalidate('base');
      invalidate('overlay');
    },
    setTheme(theme) {
      if (warnIfDestroyed('setTheme') || !model) return;
      model.setTheme(theme);
      invalidate('base');
      invalidate('overlay');
    },
    setShowDataQuality(enabled) {
      if (warnIfDestroyed('setShowDataQuality') || !model) return;
      model.setShowDataQuality(enabled);
      invalidate('base');
      invalidate('overlay');
    },
    resize(w, h) {
      if (warnIfDestroyed('resize') || !model) return;
      cssW = w ?? container.clientWidth;
      cssH = h ?? container.clientHeight;
      if (cssW > 0 && cssH > 0) {
        model.resize(cssW, cssH);
        invalidate('base');
        invalidate('overlay');
      }
    },
    scrollToLive() {
      if (warnIfDestroyed('scrollToLive') || !model) return;
      model.scrollToLive();
      invalidate('base');
      invalidate('overlay');
    },
    fitAll() {
      if (warnIfDestroyed('fitAll') || !model) return;
      model.fitAll();
      invalidate('base');
      invalidate('overlay');
    },
    on(event, cb) {
      if (warnIfDestroyed('on') || !model) return () => {};
      return model.on(event, cb);
    },
    getStats() {
      if (warnIfDestroyed('getStats') || !model) {
        return {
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
      }
      return model.getStats();
    },
    getVisibleRange() {
      if (warnIfDestroyed('getVisibleRange') || !model) {
        return { from: 0, to: 0 };
      }
      return model.getVisibleRange();
    },
    getFrameCounts() {
      return scheduler.getFrameCounts();
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      scheduler.cancel();
      for (let i = disposers.length - 1; i >= 0; i--) {
        disposers[i]();
      }
      disposers.length = 0;
      model?.destroy();
      model = null;
      renderer = null;
      wrapper.remove();
    },
  };
}
