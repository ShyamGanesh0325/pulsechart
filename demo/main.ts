// Demo application bootstrap: mounts chart, WS/simulated feed, chaos panel, and lifecycle proof.

import {
  __debugActiveResources,
  createChart,
  type ChartApi,
  type ConnectionState,
  type FeedStats,
  type ThemeMode,
} from '../src/index';
import { SimulatedFeed } from './simulated-feed';
import { TdFeed } from './td-feed';
import type { FeedClient } from './ws-feed';
import { WsFeed } from './ws-feed';

const chartEl = document.getElementById('chart')!;
const devCounterEl = document.getElementById('dev-counter')!;
const healthPillEl = document.getElementById('health-pill')!;
const statsKvEl = document.getElementById('stats-kv')!;
const resKvEl = document.getElementById('res-kv')!;
const sourceSelect = document.getElementById('source-select') as HTMLSelectElement;
const sourceAttribEl = document.getElementById('source-attrib')!;
const symbolSelect = document.getElementById('symbol-select') as HTMLSelectElement;
const themeBtn = document.getElementById('theme-btn') as HTMLButtonElement;
const fitBtn = document.getElementById('fit-btn') as HTMLButtonElement;
const helpBtn = document.getElementById('help-btn') as HTMLButtonElement;
const helpPanel = document.getElementById('help-panel')!;
const helpClose = document.getElementById('help-close') as HTMLButtonElement;
const dupSlider = document.getElementById('dup-slider') as HTMLInputElement;
const oooSlider = document.getElementById('ooo-slider') as HTMLInputElement;
const dupVal = document.getElementById('dup-val')!;
const oooVal = document.getElementById('ooo-val')!;
const dropMinBtn = document.getElementById('drop-min-btn') as HTMLButtonElement;
const killConnBtn = document.getElementById('kill-conn-btn') as HTMLButtonElement;
const destroyBtn = document.getElementById('destroy-btn') as HTMLButtonElement;
const recreateBtn = document.getElementById('recreate-btn') as HTMLButtonElement;
const stressBtn = document.getElementById('stress-btn') as HTMLButtonElement;
const stressOut = document.getElementById('stress-out')!;
const tfButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-tf]'));

const isLocalHost =
  window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';

let chart: ChartApi | null = null;
let feed: FeedClient | null = null;
let sourceKind: 'td' | 'mock' = 'mock';
let feedMode: 'TD' | 'WS' | 'Sim' = 'WS';
let connState: ConnectionState = 'connected';
let currentSymbol = symbolSelect.value;
let currentTf = '1m';
let currentTheme: ThemeMode = 'dark';
let lastTickWall = 0;

let gapDebounceTimer: number | null = null;
let pendingGapFrom = Infinity;
let pendingGapTo = -Infinity;
let inFlightBackfillSymbol: string | null = null;

function clearGapBackfillState(): void {
  if (gapDebounceTimer !== null) {
    window.clearTimeout(gapDebounceTimer);
    gapDebounceTimer = null;
  }
  pendingGapFrom = Infinity;
  pendingGapTo = -Infinity;
  inFlightBackfillSymbol = null;
}

function scheduleGapBackfill(from: number, to: number): void {
  pendingGapFrom = Math.min(pendingGapFrom, from);
  pendingGapTo = Math.max(pendingGapTo, to);
  if (gapDebounceTimer !== null) {
    window.clearTimeout(gapDebounceTimer);
  }
  gapDebounceTimer = window.setTimeout(async () => {
    gapDebounceTimer = null;
    const sym = currentSymbol;
    if (!chart || !feed || inFlightBackfillSymbol === sym) return;
    const fetchFrom = pendingGapFrom;
    const fetchTo = pendingGapTo;
    pendingGapFrom = Infinity;
    pendingGapTo = -Infinity;
    if (!Number.isFinite(fetchFrom) || !Number.isFinite(fetchTo) || fetchFrom > fetchTo) return;

    inFlightBackfillSymbol = sym;
    try {
      const bars = await feed.fetchHistory(sym, fetchFrom, fetchTo);
      if (chart && sym === currentSymbol && bars.length > 0) {
        chart.mergeHistory(bars);
      }
    } catch {
      // Ignore backfill errors during disconnect
    } finally {
      if (inFlightBackfillSymbol === sym) {
        inFlightBackfillSymbol = null;
      }
    }
  }, 300);
}

function mountChart(): void {
  if (chart) return;
  chart = createChart(chartEl, {
    theme: currentTheme,
    baseInterval: 60_000,
    staleAfterMs: 3000,
  });
  chart.setSeries({ symbol: currentSymbol });
  chart.setTimeframe(currentTf);
  chart.on('stats', renderStats);
  chart.on('gap', ({ from, to }) => scheduleGapBackfill(from, to));
}

function syncSourceUi(): void {
  const isTd = sourceKind === 'td';
  const symbols = isTd ? ['BTC/USD', 'ETH/USD'] : ['BTC-USD', 'ETH-USD'];
  symbolSelect.innerHTML = symbols.map((s) => `<option value="${s}">${s}</option>`).join('');
  if (!symbols.includes(currentSymbol)) {
    currentSymbol = symbols[0];
  }
  symbolSelect.value = currentSymbol;

  dupSlider.disabled = isTd;
  oooSlider.disabled = isTd;
  dropMinBtn.disabled = isTd;
  killConnBtn.disabled = isTd;
  const chaosTitle = isTd ? 'mock only' : '';
  for (const el of [dupSlider, oooSlider, dropMinBtn, killConnBtn]) {
    el.title = chaosTitle;
    el.style.opacity = isTd ? '0.45' : '1';
  }
  sourceAttribEl.textContent = isTd
    ? 'Source: Twelve Data (live via key-hiding proxy)'
    : `Source: ${feedMode === 'Sim' ? 'Simulated (in-browser)' : 'Mock WS'}`;
}

function startFeed(): void {
  feed?.destroy();

  const handlers = {
    onHistory: (bars: Parameters<ChartApi['setHistory']>[0]) => {
      chart?.setHistory(bars);
      lastTickWall = Date.now();
    },
    onBackfill: (bars: Parameters<ChartApi['mergeHistory']>[0]) => {
      chart?.mergeHistory(bars);
    },
    onTick: (tick: Parameters<ChartApi['pushTick']>[0]) => {
      chart?.pushTick(tick);
      lastTickWall = Date.now();
    },
    onConnectionState: (state: ConnectionState) => {
      connState = state;
      chart?.setConnectionState(state);
      updateHealthPill();
    },
    onFallback: () => {
      sourceKind = 'mock';
      sourceSelect.value = 'mock';
      feedMode = 'Sim';
      syncSourceUi();
      chart?.setSeries({ symbol: currentSymbol });
      const sim = new SimulatedFeed(handlers);
      sim.setChaos({
        duplicatePct: Number(dupSlider.value),
        outOfOrderPct: Number(oooSlider.value),
      });
      feed = sim;
      sim.start(currentSymbol);
      updateHealthPill();
    },
  };

  if (sourceKind === 'td') {
    feedMode = 'TD';
    syncSourceUi();
    const td = new TdFeed(handlers);
    feed = td;
    td.start(currentSymbol);
    return;
  }

  if (!isLocalHost) {
    feedMode = 'Sim';
    syncSourceUi();
    const sim = new SimulatedFeed(handlers);
    sim.setChaos({
      duplicatePct: Number(dupSlider.value),
      outOfOrderPct: Number(oooSlider.value),
    });
    feed = sim;
    sim.start(currentSymbol);
    updateHealthPill();
    return;
  }

  feedMode = 'WS';
  syncSourceUi();
  const ws = new WsFeed(handlers);
  ws.setChaos({
    duplicatePct: Number(dupSlider.value),
    outOfOrderPct: Number(oooSlider.value),
  });
  feed = ws;
  ws.start(currentSymbol);
}

function renderStats(stats: FeedStats): void {
  const entries: Array<[string, number]> = [
    ['received', stats.received],
    ['duplicates', stats.duplicates],
    ['late', stats.late],
    ['invalid', stats.invalid],
    ['tooOld', stats.tooOld],
    ['wrongSymbol', stats.wrongSymbol],
    ['gapsOpened', stats.gapsOpened],
    ['gapsFilled', stats.gapsFilled],
    ['backfilledBars', stats.backfilledBars],
  ];
  statsKvEl.innerHTML = entries
    .map(([k, v]) => `<span>${k}</span><strong>${v}</strong>`)
    .join('');
}

function updateHealthPill(): void {
  healthPillEl.classList.remove('stale', 'reconnecting');
  if (connState === 'reconnecting') {
    healthPillEl.classList.add('reconnecting');
    healthPillEl.textContent = `○ Reconnecting (${feedMode})`;
    return;
  }
  if (connState === 'disconnected') {
    healthPillEl.classList.add('reconnecting');
    healthPillEl.textContent = `○ Disconnected (${feedMode})`;
    return;
  }
  const staleSec = lastTickWall > 0 ? Math.floor((Date.now() - lastTickWall) / 1000) : 0;
  if (staleSec > 3) {
    healthPillEl.classList.add('stale');
    healthPillEl.textContent = `◐ Stale ${staleSec}s (${feedMode})`;
  } else {
    healthPillEl.textContent = `● Live (${feedMode})`;
  }
}

function updateResourceDisplay(): void {
  const res = __debugActiveResources();
  const counts = chart ? chart.getFrameCounts() : { base: 0, overlay: 0 };
  devCounterEl.textContent = `base: ${counts.base} | overlay: ${counts.overlay} | res: ${res.total}`;
  resKvEl.innerHTML = [
    ['listeners', res.listeners],
    ['timers', res.timers],
    ['rafs', res.rafs],
    ['observers', res.observers],
    ['total', res.total],
    ['baseFrames', counts.base],
    ['overlayFrames', counts.overlay],
  ]
    .map(([k, v]) => `<span>${k}</span><strong>${v}</strong>`)
    .join('');
  updateHealthPill();
}

async function bootstrap(): Promise<void> {
  if (isLocalHost) {
    try {
      const ctrl = new AbortController();
      const timer = window.setTimeout(() => ctrl.abort(), 1200);
      const res = await fetch('http://localhost:8787/td/health', { signal: ctrl.signal });
      window.clearTimeout(timer);
      if (res.ok) {
        const data = (await res.json()) as { keyConfigured?: boolean };
        if (data.keyConfigured) {
          sourceKind = 'td';
          sourceSelect.value = 'td';
        }
      }
    } catch {
      // Proxy unreachable -> default to mock (which falls back to SimulatedFeed)
    }
  }

  syncSourceUi();
  mountChart();
  startFeed();
  if (chart) renderStats(chart.getStats());
  window.setInterval(updateResourceDisplay, 250);
}

void bootstrap();

sourceSelect.addEventListener('change', async () => {
  const wanted = sourceSelect.value === 'td' ? 'td' : 'mock';
  if (wanted === 'td') {
    try {
      const res = await fetch('http://localhost:8787/td/health');
      const data = (await res.json()) as { keyConfigured?: boolean };
      if (!data.keyConfigured) {
        sourceSelect.value = 'mock';
        sourceAttribEl.textContent =
          'Twelve Data proxy not running on :8787 — stop npm run server and run npm run server:td';
        return;
      }
    } catch {
      sourceSelect.value = 'mock';
      sourceAttribEl.textContent =
        'Twelve Data proxy unreachable on :8787 — run npm run server:td';
      return;
    }
  }
  sourceKind = wanted;
  clearGapBackfillState();
  syncSourceUi();
  chart?.setSeries({ symbol: currentSymbol });
  startFeed();
});

symbolSelect.addEventListener('change', () => {
  currentSymbol = symbolSelect.value;
  clearGapBackfillState();
  chart?.setSeries({ symbol: currentSymbol });
  feed?.setSymbol(currentSymbol);
});

tfButtons.forEach((btn) => {
  btn.addEventListener('click', () => {
    currentTf = btn.dataset.tf!;
    chart?.setTimeframe(currentTf);
    tfButtons.forEach((b) => b.classList.toggle('active', b === btn));
  });
});

themeBtn.addEventListener('click', () => {
  currentTheme = currentTheme === 'dark' ? 'light' : 'dark';
  document.body.classList.toggle('light', currentTheme === 'light');
  chart?.setTheme(currentTheme);
  themeBtn.textContent = currentTheme === 'dark' ? 'Light' : 'Dark';
});

fitBtn.addEventListener('click', () => {
  chart?.fitAll();
});

helpBtn.addEventListener('click', () => {
  helpPanel.style.display = helpPanel.style.display === 'none' ? 'block' : 'none';
});
helpClose.addEventListener('click', () => {
  helpPanel.style.display = 'none';
});

const syncChaos = () => {
  const duplicatePct = Number(dupSlider.value);
  const outOfOrderPct = Number(oooSlider.value);
  dupVal.textContent = `${duplicatePct}%`;
  oooVal.textContent = `${outOfOrderPct}%`;
  feed?.setChaos({ duplicatePct, outOfOrderPct });
};
dupSlider.addEventListener('input', syncChaos);
oooSlider.addEventListener('input', syncChaos);

dropMinBtn.addEventListener('click', () => feed?.dropMinute());
killConnBtn.addEventListener('click', () => feed?.killConnection());

destroyBtn.addEventListener('click', () => {
  if (!chart) return;
  clearGapBackfillState();
  chart.destroy();
  chart = null;
  updateResourceDisplay();
});

recreateBtn.addEventListener('click', () => {
  if (chart) return;
  mountChart();
  startFeed();
  updateResourceDisplay();
});

stressBtn.addEventListener('click', () => {
  const before = __debugActiveResources().total;
  const host = document.createElement('div');
  host.style.width = '400px';
  host.style.height = '240px';
  host.style.position = 'fixed';
  host.style.left = '-9999px';
  document.body.appendChild(host);

  for (let i = 0; i < 100; i++) {
    const c = createChart(host);
    c.setHistory([{ time: 0, open: 100, high: 101, low: 99, close: 100, volume: 1 }]);
    c.destroy();
  }

  host.remove();
  const after = __debugActiveResources().total;
  stressOut.textContent = `Stress ×100 complete:\nresources before: ${before}, after: ${after}`;
  updateResourceDisplay();
});
