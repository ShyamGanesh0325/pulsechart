// Demo application bootstrap: mounts chart, WS/simulated feed, chaos controls, and lifecycle checks.

import {
  __debugActiveResources,
  createChart,
  type ChartApi,
  type ConnectionState,
  type ThemeMode,
} from '../src/index';
import type { FeedClient } from './simulated-feed';
import { WsFeed } from './ws-feed';

const chartContainer = document.getElementById('chart')!;
const devCounter = document.getElementById('dev-counter')!;
const symbolSelect = document.getElementById('symbol-select') as HTMLSelectElement;
const themeBtn = document.getElementById('theme-btn') as HTMLButtonElement;
const fitBtn = document.getElementById('fit-btn') as HTMLButtonElement;
const healthPill = document.getElementById('health-pill')!;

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

const statEls = {
  received: document.getElementById('st-received')!,
  duplicates: document.getElementById('st-duplicates')!,
  late: document.getElementById('st-late')!,
  invalid: document.getElementById('st-invalid')!,
  tooOld: document.getElementById('st-tooOld')!,
  gapsOpened: document.getElementById('st-gapsOpened')!,
  gapsFilled: document.getElementById('st-gapsFilled')!,
  backfilledBars: document.getElementById('st-backfilledBars')!,
};

const resEls = {
  listeners: document.getElementById('res-listeners')!,
  timers: document.getElementById('res-timers')!,
  rafs: document.getElementById('res-rafs')!,
  observers: document.getElementById('res-observers')!,
  total: document.getElementById('res-total')!,
};

let theme: ThemeMode = 'dark';
let timeframe = '1m';
let symbol = symbolSelect.value;
let chart: ChartApi | null = null;
let feed: FeedClient | null = null;
let lastTickWall = Date.now();
let connMode: 'ws' | 'simulated' = 'ws';
let connState: ConnectionState = 'connected';

function updateHealthPill(): void {
  const modeTag = connMode === 'simulated' ? ' (sim)' : ' (ws)';
  if (connState === 'reconnecting') {
    healthPill.className = 'pill reconnecting';
    healthPill.textContent = `○ Reconnecting${modeTag}`;
    return;
  }
  const staleSec = Math.floor((Date.now() - lastTickWall) / 1000);
  if (staleSec > 3) {
    healthPill.className = 'pill stale';
    healthPill.textContent = `◐ Stale ${staleSec}s${modeTag}`;
    return;
  }
  healthPill.className = 'pill live';
  healthPill.textContent = `● Live${modeTag}`;
}

function renderStats(): void {
  if (chart) {
    const s = chart.getStats();
    statEls.received.textContent = String(s.received);
    statEls.duplicates.textContent = String(s.duplicates);
    statEls.late.textContent = String(s.late);
    statEls.invalid.textContent = String(s.invalid);
    statEls.tooOld.textContent = String(s.tooOld);
    statEls.gapsOpened.textContent = String(s.gapsOpened);
    statEls.gapsFilled.textContent = String(s.gapsFilled);
    statEls.backfilledBars.textContent = String(s.backfilledBars);

    const fc = chart.getFrameCounts();
    devCounter.textContent = `base: ${fc.base} | overlay: ${fc.overlay}`;
  }

  const r = __debugActiveResources();
  resEls.listeners.textContent = String(r.listeners);
  resEls.timers.textContent = String(r.timers);
  resEls.rafs.textContent = String(r.rafs);
  resEls.observers.textContent = String(r.observers);
  resEls.total.textContent = String(r.total);
}

function mountChart(): void {
  if (chart) return;
  chart = createChart(chartContainer, {
    theme,
    baseInterval: 60_000,
  });
  chart.setTimeframe(timeframe);
  chart.on('stats', () => {
    lastTickWall = Date.now();
  });

  const wsFeed = new WsFeed(chart, symbol);
  wsFeed.onStatusChange((mode, state) => {
    connMode = mode;
    connState = state;
    updateHealthPill();
  });
  wsFeed.setChaos({
    duplicatePct: Number(dupSlider.value),
    outOfOrderPct: Number(oooSlider.value),
  });
  feed = wsFeed;
  feed.start();
  renderStats();
}

function destroyChart(): void {
  feed?.destroy();
  feed = null;
  chart?.destroy();
  chart = null;
  renderStats();
}

mountChart();

window.setInterval(() => {
  updateHealthPill();
  renderStats();
}, 250);

symbolSelect.addEventListener('change', () => {
  symbol = symbolSelect.value;
  feed?.setSymbol(symbol);
});

const tfButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('#tf-group [data-tf]'));
tfButtons.forEach((btn) => {
  btn.addEventListener('click', () => {
    timeframe = btn.dataset.tf!;
    chart?.setTimeframe(timeframe);
    tfButtons.forEach((b) => b.classList.toggle('active', b === btn));
  });
});

themeBtn.addEventListener('click', () => {
  theme = theme === 'dark' ? 'light' : 'dark';
  document.body.classList.toggle('light', theme === 'light');
  chart?.setTheme(theme);
  themeBtn.textContent = theme === 'dark' ? 'Light' : 'Dark';
});

fitBtn.addEventListener('click', () => {
  chart?.fitAll();
});

dupSlider.addEventListener('input', () => {
  const v = Number(dupSlider.value);
  dupVal.textContent = `${v}%`;
  feed?.setChaos({ duplicatePct: v });
});

oooSlider.addEventListener('input', () => {
  const v = Number(oooSlider.value);
  oooVal.textContent = `${v}%`;
  feed?.setChaos({ outOfOrderPct: v });
});

dropMinBtn.addEventListener('click', () => {
  feed?.dropMinute();
});

killConnBtn.addEventListener('click', () => {
  feed?.killConnection();
});

destroyBtn.addEventListener('click', () => {
  destroyChart();
});

recreateBtn.addEventListener('click', () => {
  mountChart();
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
    const c = createChart(host, { theme: 'dark' });
    c.setHistory([
      { time: 1_700_000_000_000, open: 100, high: 102, low: 99, close: 101, volume: 10 },
    ]);
    c.destroy();
  }

  host.remove();
  const after = __debugActiveResources().total;
  stressOut.textContent = `Stress ×100 done — resources before: ${before}, after: ${after}`;
  renderStats();
});
