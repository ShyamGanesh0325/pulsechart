// Twelve Data key-hiding proxy (REST /td/history + WS relay /td/ws) plus mock fallback routes.

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { URL } from 'node:url';
import { WebSocket, WebSocketServer } from 'ws';

// Load .env.local manually if not already loaded via --env-file-if-exists
if (!process.env.TWELVEDATA_API_KEY && fs.existsSync(path.resolve('.env.local'))) {
  const lines = fs.readFileSync(path.resolve('.env.local'), 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
    if (m && !process.env[m[1]]) {
      process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
    }
  }
}

const PORT = Number(process.env.PORT) || 8787;
const API_KEY = process.env.TWELVEDATA_API_KEY || '';
const MIN_MS = 60_000;

const CACHE_TTL_MS = 15_000;
const SYMBOL_COOLDOWN_MS = 8_000;
const HEARTBEAT_MS = 10_000;

// --- Twelve Data REST cache & rate limiter ---
const historyCache = new Map(); // cacheKey -> { expiresAt, bars }
const lastUpstreamCallAt = new Map(); // symbol -> timestamp

function formatUtcIsoNoMs(ms) {
  const d = new Date(ms);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mi = String(d.getUTCMinutes()).padStart(2, '0');
  const ss = String(d.getUTCSeconds()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}T${hh}:${mi}:${ss}`;
}

function parseUtcDatetime(dt) {
  // "YYYY-MM-DD HH:mm:ss" -> UTC ms
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/.exec(dt);
  if (!m) return Number.NaN;
  return Date.UTC(
    Number(m[1]),
    Number(m[2]) - 1,
    Number(m[3]),
    Number(m[4]),
    Number(m[5]),
    Number(m[6]),
  );
}

async function handleTdHistory(url, res) {
  if (!API_KEY) {
    res.writeHead(503, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'TWELVEDATA_API_KEY not configured' }));
    return;
  }

  const symbol = url.searchParams.get('symbol') || 'BTC/USD';
  const now = Date.now();
  const toRaw = Number(url.searchParams.get('to')) || now;
  const fromRaw = Number(url.searchParams.get('from')) || toRaw - 5000 * MIN_MS;

  const fromBucket = Math.floor(fromRaw / MIN_MS) * MIN_MS;
  const toBucket = Math.floor(toRaw / MIN_MS) * MIN_MS;
  const cacheKey = `${symbol}|${fromBucket}|${toBucket}`;

  const cached = historyCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ symbol, bars: cached.bars, cached: true }));
    return;
  }

  const lastCall = lastUpstreamCallAt.get(symbol) ?? 0;
  if (now - lastCall < SYMBOL_COOLDOWN_MS) {
    res.writeHead(429, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        code: 429,
        message: `Rate limited: max 1 upstream call per ${SYMBOL_COOLDOWN_MS / 1000}s for ${symbol}`,
      }),
    );
    return;
  }

  lastUpstreamCallAt.set(symbol, now);
  const startDate = formatUtcIsoNoMs(fromBucket);
  const endDate = formatUtcIsoNoMs(toBucket);

  const upstreamUrl =
    `https://api.twelvedata.com/time_series` +
    `?symbol=${encodeURIComponent(symbol)}` +
    `&interval=1min&timezone=UTC&order=asc&outputsize=5000` +
    `&start_date=${encodeURIComponent(startDate)}` +
    `&end_date=${encodeURIComponent(endDate)}` +
    `&apikey=${encodeURIComponent(API_KEY)}`;

  const redactedUrl = upstreamUrl.replace(/apikey=[^&]+/, 'apikey=REDACTED');
  console.log(`[td-proxy] GET ${redactedUrl}`);

  try {
    const upstreamRes = await fetch(upstreamUrl);
    const rawText = await upstreamRes.text();
    const data = JSON.parse(rawText);

    if (data.status === 'error') {
      console.error(`[td-proxy] upstream error status=${upstreamRes.status} body=${rawText.slice(0, 500)}`);
      res.writeHead(502, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ code: data.code ?? 502, message: data.message ?? 'Upstream error' }));
      return;
    }

    const values = Array.isArray(data.values) ? data.values : [];
    const bars = [];
    for (let i = 0; i < values.length; i++) {
      const v = values[i];
      const time = parseUtcDatetime(v.datetime);
      const open = Number.parseFloat(v.open);
      const high = Number.parseFloat(v.high);
      const low = Number.parseFloat(v.low);
      const close = Number.parseFloat(v.close);
      const volume = v.volume !== undefined ? Number.parseFloat(v.volume) || 0 : 0;
      if (
        Number.isFinite(time) &&
        Number.isFinite(open) &&
        Number.isFinite(high) &&
        Number.isFinite(low) &&
        Number.isFinite(close)
      ) {
        bars.push({ time, open, high, low, close, volume, symbol });
      }
    }

    historyCache.set(cacheKey, { expiresAt: Date.now() + CACHE_TTL_MS, bars });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ symbol, bars }));
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Upstream fetch failed';
    console.error(`[td-proxy] Fetch failed for ${symbol}:`, msg);
    res.writeHead(502, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ code: 502, message: msg }));
  }
}

// --- Mock generator (for "Mock (chaos)" source on same port) ---
const MOCK_BASE = { 'BTC-USD': 42_500, 'ETH-USD': 2_450 };
function hashInt(n) {
  let x = n | 0;
  x = ((x >>> 16) ^ x) * 0x45d9f3b;
  x = ((x >>> 16) ^ x) * 0x45d9f3b;
  x = (x >>> 16) ^ x;
  return (x >>> 0) / 0x100000000;
}
function symbolSeed(sym) {
  let h = 2166136261;
  for (let i = 0; i < sym.length; i++) {
    h ^= sym.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h | 0;
}
function mockPriceAt(sym, tMs) {
  const base = MOCK_BASE[sym] ?? 1000;
  const seed = symbolSeed(sym);
  const mins = tMs / MIN_MS;
  const wave =
    Math.sin(mins * 0.015 + (seed & 0xff)) * (base * 0.012) +
    Math.sin(mins * 0.07 + ((seed >>> 8) & 0xff)) * (base * 0.004) +
    Math.cos(mins * 0.23) * (base * 0.0015);
  const secBucket = Math.floor(tMs / 1000);
  const noise = (hashInt(seed ^ secBucket) - 0.5) * (base * 0.0008);
  return Math.max(1, Number((base + wave + noise).toFixed(2)));
}
function generateMockBar(sym, bucketMs) {
  const seed = symbolSeed(sym) ^ (Math.floor(bucketMs / MIN_MS) | 0);
  const open = mockPriceAt(sym, bucketMs);
  const close = mockPriceAt(sym, bucketMs + MIN_MS - 1000);
  const p1 = mockPriceAt(sym, bucketMs + 15_000);
  const p2 = mockPriceAt(sym, bucketMs + 40_000);
  const high = Number((Math.max(open, close, p1, p2) * (1 + hashInt(seed + 1) * 0.0006)).toFixed(2));
  const low = Number((Math.min(open, close, p1, p2) * (1 - hashInt(seed + 2) * 0.0006)).toFixed(2));
  const volume = Number((5 + hashInt(seed + 3) * 45).toFixed(2));
  return { time: bucketMs, open, high, low, close, volume };
}

const server = http.createServer(async (req, res) => {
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
    res.end(JSON.stringify({ ok: true, keyConfigured: Boolean(API_KEY) }));
    return;
  }

  if (req.method === 'GET' && url.pathname === '/td/history') {
    await handleTdHistory(url, res);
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
      bars.push(generateMockBar(symbol, b));
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ symbol, bars }));
    return;
  }

  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'Not found' }));
});

// --- Twelve Data single upstream WS relay ---
const tdClients = new Map(); // ws -> activeSymbol | null
let upstreamWs = null;
let heartbeatTimer = null;
let upstreamReconnectTimer = null;
let upstreamAttempt = 0;
const subscribedUpstreamSymbols = new Set();
const lastDayVolume = new Map(); // symbol -> number
const rawWsLogCounts = new Map(); // symbol -> number (first 5 per symbol)

function desiredTdSymbols() {
  const syms = new Set();
  for (const sym of tdClients.values()) {
    if (sym) syms.add(sym);
  }
  return syms;
}

function syncUpstreamSubscriptions() {
  if (!upstreamWs || upstreamWs.readyState !== WebSocket.OPEN) return;
  const desired = desiredTdSymbols();

  const toUnsub = [];
  for (const s of subscribedUpstreamSymbols) {
    if (!desired.has(s)) toUnsub.push(s);
  }
  if (toUnsub.length > 0) {
    upstreamWs.send(JSON.stringify({ action: 'unsubscribe', params: { symbols: toUnsub.join(',') } }));
    for (const s of toUnsub) subscribedUpstreamSymbols.delete(s);
  }

  const toSub = [];
  for (const s of desired) {
    if (!subscribedUpstreamSymbols.has(s)) toSub.push(s);
  }
  if (toSub.length > 0) {
    upstreamWs.send(JSON.stringify({ action: 'subscribe', params: { symbols: toSub.join(',') } }));
    for (const s of toSub) subscribedUpstreamSymbols.add(s);
  }
}

function stopUpstream() {
  if (heartbeatTimer !== null) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  if (upstreamReconnectTimer !== null) {
    clearTimeout(upstreamReconnectTimer);
    upstreamReconnectTimer = null;
  }
  subscribedUpstreamSymbols.clear();
  if (upstreamWs) {
    upstreamWs.onopen = null;
    upstreamWs.onmessage = null;
    upstreamWs.onclose = null;
    upstreamWs.onerror = null;
    upstreamWs.close();
    upstreamWs = null;
  }
}

function ensureUpstream() {
  if (!API_KEY || tdClients.size === 0 || upstreamWs) return;
  const ws = new WebSocket(`wss://ws.twelvedata.com/v1/quotes/price?apikey=${encodeURIComponent(API_KEY)}`);
  upstreamWs = ws;

  ws.onopen = () => {
    upstreamAttempt = 0;
    syncUpstreamSubscriptions();
    if (heartbeatTimer !== null) clearInterval(heartbeatTimer);
    heartbeatTimer = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ action: 'heartbeat' }));
      }
    }, HEARTBEAT_MS);
  };

  ws.onmessage = (evt) => {
    try {
      const rawStr = String(evt.data);
      const msg = JSON.parse(rawStr);
      const symKey = msg.symbol ? String(msg.symbol) : String(msg.event ?? 'unknown');
      const seen = rawWsLogCounts.get(symKey) ?? 0;
      if (seen < 5) {
        rawWsLogCounts.set(symKey, seen + 1);
        console.log(`[td-proxy] raw upstream ws (${symKey} #${seen + 1}): ${rawStr}`);
      }
      if (msg.event === 'heartbeat') return;
      if (msg.event === 'subscribe-status') {
        if (Array.isArray(msg.fails) && msg.fails.length > 0) {
          console.warn('[td-proxy] Twelve Data subscribe fails:', msg.fails);
        }
        return;
      }
      if (msg.event === 'price' && msg.symbol && Number.isFinite(Number(msg.price))) {
        const sym = String(msg.symbol);
        const price = Number(msg.price);
        const ts = Number(msg.timestamp) || Math.floor(Date.now() / 1000);
        let size = 0;
        if (msg.day_volume !== undefined) {
          const dv = Number(msg.day_volume);
          if (Number.isFinite(dv)) {
            const prev = lastDayVolume.get(sym);
            if (prev !== undefined && dv > prev) {
              size = dv - prev;
            }
            lastDayVolume.set(sym, dv);
          }
        }
        const payload = JSON.stringify({
          type: 'tick',
          symbol: sym,
          tick: {
            t: ts * 1000,
            price,
            size,
            id: `${sym}|${ts}|${price}`,
            symbol: sym,
          },
        });
        if (seen < 5) {
          console.log(`[td-proxy] forwarded tick (${sym} #${seen + 1}): ${payload}`);
        }
        for (const [clientWs, clientSym] of tdClients.entries()) {
          if (clientWs.readyState === WebSocket.OPEN && clientSym === sym) {
            clientWs.send(payload);
          }
        }
      }
    } catch {
      // Ignore malformed upstream message
    }
  };

  ws.onclose = () => {
    stopUpstream();
    if (tdClients.size > 0) {
      const delay = Math.min(16_000, 1000 * Math.pow(2, upstreamAttempt));
      upstreamAttempt++;
      upstreamReconnectTimer = setTimeout(() => {
        upstreamReconnectTimer = null;
        ensureUpstream();
      }, delay);
    }
  };

  ws.onerror = () => {
    // onclose handles reconnect
  };
}

const wss = new WebSocketServer({ server });
let mockSeq = 0;

wss.on('connection', (ws, req) => {
  const reqUrl = new URL(req.url ?? '/', `http://localhost:${PORT}`);
  if (reqUrl.pathname === '/td/ws') {
    if (!API_KEY) {
      ws.close(1008, 'TWELVEDATA_API_KEY not configured');
      return;
    }
    tdClients.set(ws, null);
    ensureUpstream();

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(String(raw));
        if (msg.type === 'subscribe' && typeof msg.symbol === 'string') {
          tdClients.set(ws, msg.symbol);
          ensureUpstream();
          syncUpstreamSubscriptions();
        } else if (msg.type === 'unsubscribe') {
          tdClients.set(ws, null);
          syncUpstreamSubscriptions();
        }
      } catch {
        // Ignore malformed
      }
    });

    ws.on('close', () => {
      tdClients.delete(ws);
      if (tdClients.size === 0) {
        stopUpstream();
      } else {
        syncUpstreamSubscriptions();
      }
    });
    return;
  }

  // Mock WS fallback on /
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
    if (ws.readyState !== ws.OPEN || gen !== subGen || tick.symbol !== symbol) return;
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
      mockSeq++;
      const tick = {
        t: now,
        price: mockPriceAt(activeSymbol, now),
        size: Number((0.1 + Math.random() * 2.5).toFixed(4)),
        id: `srv-${mockSeq}`,
        symbol: activeSymbol,
      };
      if (Math.random() * 100 < outOfOrderPct) {
        schedule(() => sendTick(tick, gen), 2000 + Math.random() * 88_000, gen);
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
        if (msg.dropMinute) droppedMinuteBucket = Math.floor(Date.now() / MIN_MS) * MIN_MS + MIN_MS;
        if (msg.disconnect) ws.close(1011, 'chaos disconnect');
      }
    } catch {
      // Ignore
    }
  });

  ws.on('close', () => {
    subGen++;
    stopStream();
  });
});

function shutdown() {
  stopUpstream();
  wss.close(() => process.exit(0));
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

server.listen(PORT, () => {
  console.log(
    `PulseChart server on :${PORT} | mock: on | twelvedata: ${API_KEY ? 'on' : 'off'} (key configured: ${API_KEY ? 'yes' : 'no'})`,
  );
});
