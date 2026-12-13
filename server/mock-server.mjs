// Mock WebSocket and HTTP history server with chaos injection controls.

import http from 'node:http';
import { URL } from 'node:url';
import { WebSocketServer } from 'ws';

const PORT = Number(process.env.PORT) || 8787;
const MIN_MS = 60_000;

const SYMBOL_BASE = {
  'BTC-USD': 42_500,
  'ETH-USD': 2_450,
};

function hashInt(n) {
  let x = n | 0;
  x = ((x >>> 16) ^ x) * 0x45d9f3b;
  x = ((x >>> 16) ^ x) * 0x45d9f3b;
  x = (x >>> 16) ^ x;
  return (x >>> 0) / 0x100000000;
}

function symbolSeed(symbol) {
  let h = 2166136261;
  for (let i = 0; i < symbol.length; i++) {
    h ^= symbol.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h | 0;
}

/** Deterministic price curve so history and live ticks stay consistent. */
function priceAt(symbol, tMs) {
  const base = SYMBOL_BASE[symbol] ?? 1000;
  const seed = symbolSeed(symbol);
  const mins = tMs / MIN_MS;
  const wave =
    Math.sin(mins * 0.015 + (seed & 0xff)) * (base * 0.012) +
    Math.sin(mins * 0.07 + ((seed >>> 8) & 0xff)) * (base * 0.004) +
    Math.cos(mins * 0.23) * (base * 0.0015);
  const secBucket = Math.floor(tMs / 1000);
  const noise = (hashInt(seed ^ secBucket) - 0.5) * (base * 0.0008);
  return Math.max(1, Number((base + wave + noise).toFixed(2)));
}

function generateBar(symbol, bucketMs) {
  const seed = symbolSeed(symbol) ^ (Math.floor(bucketMs / MIN_MS) | 0);
  const open = priceAt(symbol, bucketMs);
  const close = priceAt(symbol, bucketMs + MIN_MS - 1000);
  const p1 = priceAt(symbol, bucketMs + 15_000);
  const p2 = priceAt(symbol, bucketMs + 40_000);
  const high = Number((Math.max(open, close, p1, p2) * (1 + hashInt(seed + 1) * 0.0006)).toFixed(2));
  const low = Number((Math.min(open, close, p1, p2) * (1 - hashInt(seed + 2) * 0.0006)).toFixed(2));
  const volume = Number((5 + hashInt(seed + 3) * 45).toFixed(2));
  return { time: bucketMs, open, high, low, close, volume };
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

  const url = new URL(req.url ?? '/', `http://localhost:${PORT}`);
  if (req.method === 'GET' && url.pathname === '/td/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, keyConfigured: false }));
    return;
  }

  if (req.method === 'GET' && url.pathname === '/td/history') {
    res.writeHead(503, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        code: 503,
        message: 'Twelve Data proxy not running. Start with: npm run server:td',
      }),
    );
    return;
  }

  if (req.method === 'GET' && url.pathname === '/history') {
    const symbol = url.searchParams.get('symbol') || 'BTC-USD';
    const now = Date.now();
    const toRaw = Number(url.searchParams.get('to')) || now;
    const fromRaw = Number(url.searchParams.get('from')) || toRaw - 10_080 * MIN_MS;

    const fromBucket = Math.floor(fromRaw / MIN_MS) * MIN_MS;
    const toBucket = Math.floor(toRaw / MIN_MS) * MIN_MS;

    const bars = [];
    for (let b = fromBucket; b <= toBucket && bars.length < 20_000; b += MIN_MS) {
      bars.push(generateBar(symbol, b));
    }

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ symbol, bars }));
    return;
  }

  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'Not found' }));
});

const wss = new WebSocketServer({ server });
let seq = 0;

wss.on('connection', (ws, req) => {
  const reqUrl = new URL(req.url ?? '/', `http://localhost:${PORT}`);
  if (reqUrl.pathname === '/td/ws') {
    ws.close(1008, 'Twelve Data proxy not running (start with npm run server:td)');
    return;
  }
  let symbol = 'BTC-USD';
  let duplicatePct = 0;
  let outOfOrderPct = 0;
  let droppedMinuteBucket = -1;
  let subGen = 0;
  let interval = null;
  const timers = new Set();

  const clearTimers = () => {
    for (const id of timers) clearTimeout(id);
    timers.clear();
  };

  const stopStream = () => {
    if (interval !== null) {
      clearInterval(interval);
      interval = null;
    }
    clearTimers();
  };

  const schedule = (fn, ms, gen) => {
    const id = setTimeout(() => {
      timers.delete(id);
      if (ws.readyState === ws.OPEN && gen === subGen) fn();
    }, ms);
    timers.add(id);
  };

  const sendTick = (tick, gen) => {
    if (ws.readyState !== ws.OPEN || gen !== subGen) return;
    if (tick.symbol !== symbol) return;
    ws.send(JSON.stringify({ type: 'tick', symbol: tick.symbol, tick }));
  };

  const startStream = () => {
    stopStream();
    subGen++;
    const gen = subGen;
    const activeSymbol = symbol;

    interval = setInterval(() => {
      if (ws.readyState !== ws.OPEN || gen !== subGen) return;
      const now = Date.now();
      const bucket = Math.floor(now / MIN_MS) * MIN_MS;
      if (bucket === droppedMinuteBucket) return;

      seq++;
      const tick = {
        t: now,
        price: priceAt(activeSymbol, now),
        size: Number((0.1 + Math.random() * 2.5).toFixed(4)),
        id: `srv-${seq}`,
        symbol: activeSymbol,
      };

      if (Math.random() * 100 < outOfOrderPct) {
        const delay = 2000 + Math.random() * 88_000;
        schedule(() => sendTick(tick, gen), delay, gen);
      } else {
        sendTick(tick, gen);
      }

      if (Math.random() * 100 < duplicatePct) {
        schedule(() => sendTick(tick, gen), 150 + Math.random() * 450, gen);
      }
    }, 1000);
  };

  startStream();

  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(String(raw));
      if (msg.type === 'subscribe' && typeof msg.symbol === 'string') {
        if (msg.symbol !== symbol) {
          symbol = msg.symbol;
          droppedMinuteBucket = -1;
          startStream();
        }
      } else if (msg.type === 'unsubscribe') {
        subGen++;
        stopStream();
      } else if (msg.type === 'chaos') {
        if (typeof msg.duplicatePct === 'number') duplicatePct = msg.duplicatePct;
        if (typeof msg.outOfOrderPct === 'number') outOfOrderPct = msg.outOfOrderPct;
        if (msg.dropMinute) {
          droppedMinuteBucket = Math.floor(Date.now() / MIN_MS) * MIN_MS + MIN_MS;
        }
        if (msg.disconnect) {
          ws.close(1011, 'chaos disconnect');
        }
      }
    } catch {
      // Ignore malformed messages
    }
  });

  ws.on('close', () => {
    subGen++;
    stopStream();
  });
});

server.listen(PORT, () => {
  console.log(`PulseChart mock server listening on http://localhost:${PORT}`);
});
