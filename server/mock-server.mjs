// Mock WebSocket and HTTP history server with deterministic seeded generator and chaos injection.

import http from 'node:http';
import { WebSocketServer } from 'ws';

const PORT = Number(process.env.PORT || 8080);
const MIN = 60_000;

const SYMBOLS = {
  'BTC-USD': { basePrice: 42_500, step: 35 },
  'ETH-USD': { basePrice: 2_350, step: 3.2 },
};

/** Deterministic hash in [0, 1) from symbol and minute index so history and live match. */
function seededRand(symbol, bucketIdx, salt = 0) {
  let h = 2166136261 ^ salt;
  for (let i = 0; i < symbol.length; i++) {
    h ^= symbol.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  h ^= bucketIdx & 0xffffffff;
  h = Math.imul(h, 16777619);
  h ^= (bucketIdx / 0x100000000) | 0;
  h = Math.imul(h, 16777619);
  return ((h >>> 0) % 1_000_000) / 1_000_000;
}

function generateBar(symbol, bucketTime) {
  const cfg = SYMBOLS[symbol] || SYMBOLS['BTC-USD'];
  const idx = Math.floor(bucketTime / MIN);
  // Smooth deterministic walk anchored around basePrice
  const drift =
    Math.sin(idx * 0.03) * cfg.step * 8 +
    Math.cos(idx * 0.007) * cfg.step * 14;
  const r1 = seededRand(symbol, idx, 1) - 0.5;
  const r2 = seededRand(symbol, idx, 2) - 0.5;
  const r3 = seededRand(symbol, idx, 3);
  const r4 = seededRand(symbol, idx, 4);

  const open = Math.max(1, cfg.basePrice + drift + r1 * cfg.step);
  const close = Math.max(1, cfg.basePrice + drift + r2 * cfg.step);
  const high = Math.max(open, close) + r3 * cfg.step * 0.8;
  const low = Math.max(0.5, Math.min(open, close) - r4 * cfg.step * 0.8);
  const volume = 5 + seededRand(symbol, idx, 5) * 45;

  return {
    time: bucketTime,
    open: Number(open.toFixed(2)),
    high: Number(high.toFixed(2)),
    low: Number(low.toFixed(2)),
    close: Number(close.toFixed(2)),
    volume: Number(volume.toFixed(2)),
  };
}

function generateHistory(symbol, fromMs, toMs) {
  const start = Math.floor(fromMs / MIN) * MIN;
  const end = Math.floor(toMs / MIN) * MIN;
  const bars = [];
  for (let t = start; t <= end; t += MIN) {
    bars.push(generateBar(symbol, t));
  }
  return bars;
}

const server = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  const url = new URL(req.url || '/', `http://localhost:${PORT}`);
  if (req.method === 'GET' && url.pathname === '/history') {
    const symbol = url.searchParams.get('symbol') || 'BTC-USD';
    const now = Date.now();
    const to = Number(url.searchParams.get('to') || now);
    const from = Number(url.searchParams.get('from') || to - 500 * MIN);
    const bars = generateHistory(symbol, from, to);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ symbol, bars }));
    return;
  }

  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'Not found' }));
});

const wss = new WebSocketServer({ server });
const clients = new Set();

let seq = 0;

wss.on('connection', (ws) => {
  const state = {
    ws,
    symbol: 'BTC-USD',
    duplicatePct: 0,
    outOfOrderPct: 0,
    dropUntilBucket: -1,
    timers: new Set(),
  };
  clients.add(state);

  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(String(raw));
      if (msg.type === 'subscribe' && typeof msg.symbol === 'string') {
        state.symbol = msg.symbol;
      } else if (msg.type === 'chaos') {
        if (typeof msg.duplicatePct === 'number') {
          state.duplicatePct = Math.max(0, Math.min(100, msg.duplicatePct));
        }
        if (typeof msg.outOfOrderPct === 'number') {
          state.outOfOrderPct = Math.max(0, Math.min(100, msg.outOfOrderPct));
        }
        if (msg.dropMinute) {
          const nextMinute = Math.floor(Date.now() / MIN) * MIN + MIN;
          state.dropUntilBucket = nextMinute;
        }
        if (msg.disconnect) {
          ws.close(4000, 'Chaos disconnect');
        }
      }
    } catch {
      // Ignore malformed client message
    }
  });

  ws.on('close', () => {
    for (const t of state.timers) {
      clearTimeout(t);
    }
    state.timers.clear();
    clients.delete(state);
  });
});

// Broadcast ~1/s ticks per subscribed client
setInterval(() => {
  const now = Date.now();
  const bucket = Math.floor(now / MIN) * MIN;

  for (const state of clients) {
    if (state.ws.readyState !== 1) continue;
    if (state.dropUntilBucket === bucket) {
      // Suppress this full minute to create a real gap
      continue;
    }

    const bar = generateBar(state.symbol, bucket);
    const jitter = (Math.random() - 0.5) * (bar.high - bar.low);
    const price = Number(Math.max(0.5, bar.close + jitter).toFixed(2));
    const tick = {
      type: 'tick',
      symbol: state.symbol,
      t: now,
      price,
      size: Number((0.1 + Math.random() * 2.5).toFixed(3)),
      id: `${state.symbol}-${++seq}`,
    };

    const sendPayload = (payload) => {
      if (state.ws.readyState === 1) {
        state.ws.send(JSON.stringify(payload));
      }
    };

    if (Math.random() * 100 < state.outOfOrderPct) {
      const delayMs = 2_000 + Math.random() * 88_000;
      const timer = setTimeout(() => {
        state.timers.delete(timer);
        sendPayload(tick);
      }, delayMs);
      state.timers.add(timer);
    } else {
      sendPayload(tick);
    }

    if (Math.random() * 100 < state.duplicatePct) {
      const dupTimer = setTimeout(() => {
        state.timers.delete(dupTimer);
        sendPayload(tick);
      }, 80);
      state.timers.add(dupTimer);
    }
  }
}, 1000);

server.listen(PORT, () => {
  console.log(`PulseChart mock server listening on http://localhost:${PORT}`);
});
