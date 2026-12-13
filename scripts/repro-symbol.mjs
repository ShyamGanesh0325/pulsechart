// Repro script: diagnoses cross-symbol tick leaks on BTC-USD -> ETH-USD switch under outOfOrderPct=50.

import { WebSocket } from 'ws';

const WS_URL = process.env.WS_URL || 'ws://localhost:8787';
const HTTP_BASE = process.env.HTTP_BASE || 'http://localhost:8787';
const WARMUP_MS = Number(process.env.WARMUP_MS ?? 20_000);
const OBSERVE_MS = Number(process.env.OBSERVE_MS ?? 60_000);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main() {
  const ws = new WebSocket(WS_URL);
  let phase = 'btc';
  let totalAfterSwitch = 0;
  let leakedCount = 0;

  ws.on('message', (raw) => {
    const msg = JSON.parse(String(raw));
    if (msg.type !== 'tick' || !msg.tick) return;
    const tick = msg.tick;
    if (phase === 'eth') {
      totalAfterSwitch++;
      const sym = tick.symbol ?? msg.symbol ?? '(missing)';
      const flagged = tick.price > 10_000;
      if (flagged) leakedCount++;
      console.log(
        `[after-switch #${totalAfterSwitch}] msg.symbol=${msg.symbol} tick.symbol=${tick.symbol} price=${tick.price} t=${tick.t}${flagged ? '  <-- LEAK (price > 10000)!' : ''}`,
      );
      if (sym === '(missing)') {
        console.log('  -> WARNING: tick missing symbol field');
      }
    }
  });

  await new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });

  console.log(`Connected to ${WS_URL}. Subscribing BTC-USD with outOfOrderPct=50...`);
  ws.send(JSON.stringify({ type: 'subscribe', symbol: 'BTC-USD' }));
  ws.send(JSON.stringify({ type: 'chaos', outOfOrderPct: 50, duplicatePct: 0 }));

  console.log(`Waiting ${WARMUP_MS / 1000}s for delayed BTC ticks to queue...`);
  await sleep(WARMUP_MS);

  console.log('Switching to ETH-USD...');
  phase = 'eth';
  ws.send(JSON.stringify({ type: 'subscribe', symbol: 'ETH-USD' }));
  const now = Date.now();
  const histRes = await fetch(`${HTTP_BASE}/history?symbol=ETH-USD&from=${now - 10 * 60_000}&to=${now}`);
  const histJson = await histRes.json();
  console.log(`Fetched ETH history: ${histJson.bars?.length ?? 0} bars. Observing for ${OBSERVE_MS / 1000}s...`);

  await sleep(OBSERVE_MS);
  ws.close();

  console.log(`Done. Messages after switch: ${totalAfterSwitch}, leaked (price > 10000): ${leakedCount}`);
  if (leakedCount > 0) {
    process.exitCode = 1;
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
