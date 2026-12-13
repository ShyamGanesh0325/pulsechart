// Demo application bootstrap: loads 2,000 synthetic 1m bars and streams random ticks.

import { __debugActiveResources, createChart, type Bar } from '../src/index';

const container = document.getElementById('chart')!;
const devCounter = document.getElementById('dev-counter')!;
const themeBtn = document.getElementById('theme-btn') as HTMLButtonElement;
const fitBtn = document.getElementById('fit-btn') as HTMLButtonElement;
const tfButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-tf]'));

const chart = createChart(container, { theme: 'dark', baseInterval: 60_000 });
chart.setSeries({ symbol: 'BTC-USD', name: 'Bitcoin / USD' });

const MIN = 60_000;
const nowBucket = Math.floor(Date.now() / MIN) * MIN;
const startBucket = nowBucket - 1999 * MIN;

const history: Bar[] = [];
let price = 42_500;
for (let i = 0; i < 2000; i++) {
  const open = price;
  const delta = (Math.random() - 0.495) * 40;
  const close = Math.max(100, open + delta);
  const high = Math.max(open, close) + Math.random() * 20;
  const low = Math.min(open, close) - Math.random() * 20;
  const volume = 5 + Math.random() * 45;
  history.push({ time: startBucket + i * MIN, open, high, low, close, volume });
  price = close;
}

chart.setHistory(history);

// Push a random tick every second
window.setInterval(() => {
  price = Math.max(100, price + (Math.random() - 0.5) * 18);
  chart.pushTick({
    t: Date.now(),
    price,
    size: 0.1 + Math.random() * 2,
  });
}, 1000);

// Update dev frame counter (base vs overlay frames + active resources)
window.setInterval(() => {
  const counts = chart.getFrameCounts();
  const res = __debugActiveResources();
  devCounter.textContent = `base: ${counts.base} | overlay: ${counts.overlay} | res: ${res.total}`;
}, 200);

tfButtons.forEach((btn) => {
  btn.addEventListener('click', () => {
    const tf = btn.dataset.tf!;
    chart.setTimeframe(tf);
    tfButtons.forEach((b) => b.classList.toggle('active', b === btn));
  });
});

let theme: 'dark' | 'light' = 'dark';
themeBtn.addEventListener('click', () => {
  theme = theme === 'dark' ? 'light' : 'dark';
  chart.setTheme(theme);
  themeBtn.textContent = theme === 'dark' ? 'Light' : 'Dark';
});

fitBtn.addEventListener('click', () => {
  chart.fitAll();
});
