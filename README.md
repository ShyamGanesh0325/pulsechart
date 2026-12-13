# PulseChart

> A lean, framework-agnostic, real-time financial charting engine.  
> Zero runtime dependencies. Pure-TS core with no DOM, a Canvas2D renderer, and a thin web host.  
> Designed so the core can be ported line-for-line to Dart/Flutter.

![PulseChart Demo Screenshot Placeholder](docs/screenshot-placeholder.png)

---

## Quick Start

```bash
npm install
npm run server   # Starts mock WebSocket + HTTP history server on :8787
npm run dev      # Starts Vite demo on :5173 (auto-falls back to SimulatedFeed if :8787 is down)
```

### Using Twelve Data (Live Market Data)

1. Copy `.env.example` to `.env.local` and set your API key:
   ```bash
   cp .env.example .env.local
   # edit .env.local: TWELVEDATA_API_KEY=your_key_here
   ```
2. Start the key-hiding Node proxy and the Vite demo:
   ```bash
   npm run server:td   # Loads .env.local via node --env-file=.env.local on :8787
   npm run dev         # Demo detects /td/health keyConfigured:true and defaults to Twelve Data
   ```

**Why a Node proxy?**  
The Twelve Data API key must **never** reach the browser (where it would be exposed in DevTools, network requests, and bundles). `server/td-proxy.mjs` keeps `TWELVEDATA_API_KEY` on the server, caches `/td/history` responses for 15s (max 1 upstream call per symbol per 8s for credit protection), and maintains a single upstream WebSocket relay (`/td/ws`) with heartbeats and backoff.

> **Note on crypto volume:** Twelve Data's live crypto quote stream does not include per-tick trade sizes; `td-proxy.mjs` computes positive `day_volume` deltas when present (else `0`), while historical volume bars come from `/td/history`.

Other scripts:
- `npm test` — run core Vitest suite (Node environment, no DOM)
- `npm run typecheck:core` — verify `src/core/**` compiles with `lib: ["ES2020"]` and zero DOM types
- `npm run build` — build ESM (`dist/pulsechart.js`) + IIFE (`dist/pulsechart.iife.js`)

---

## API Reference

### TypeScript (ESM)

```ts
import { createChart, type Bar, type Tick } from 'pulsechart';

const chart = createChart(document.getElementById('chart')!, {
  theme: 'dark',
  baseInterval: 60_000,
  timeframes: ['1m', '5m', '15m', '1h', '4h'],
  maxBars: 50_000,
  timezoneOffsetMin: 0,
  staleAfterMs: 3000,
  showDataQuality: true,
});

chart.setSeries({ symbol: 'BTC-USD', name: 'Bitcoin / USD' });
chart.setHistory(bars);
chart.pushTick({ t: Date.now(), price: 42510.5, size: 0.4, id: 't-1', symbol: 'BTC-USD' });
chart.setTimeframe('5m');

const unsub = chart.on('rangeSelect', (stats) => {
  console.log('Range stats:', stats);
});

// Clean teardown
unsub();
chart.destroy();
```

### Vanilla JS (`<script>` IIFE)

```html
<div id="chart" style="width: 800px; height: 420px;"></div>
<script src="./dist/pulsechart.iife.js"></script>
<script>
  const chart = window.PulseChart.createChart(document.getElementById('chart'), { theme: 'dark' });
  chart.setSeries({ symbol: 'BTC-USD' });
  chart.setHistory([
    { time: 1700000040000, open: 42000, high: 42100, low: 41950, close: 42050, volume: 12 },
  ]);
</script>
```

### Methods

- `setSeries({ symbol, name? })` — sets active symbol; resets store, gaps, dedupe ring, caches, ranges, and stats when switching symbols.
- `setHistory(bars)` — sorts, dedupes by time (last wins), validates, replaces series with `HISTORY` provenance, recomputes gaps, and resets stats.
- `pushTick(tick)` — `{ t, price, size, id?, symbol? }` aggregated into base bars and incremental timeframe caches.
- `pushBar(bar)` — candle-level update with optional `version`.
- `mergeHistory(bars)` — authoritative backfill for closed bars (`BACKFILLED`); merges current live bucket (`max(high)`, `min(low)`, keeps live close, `max(volume)`).
- `setConnectionState('connected' | 'reconnecting' | 'disconnected')`
- `setTimeframe(tf)` / `setTheme('dark' | 'light')` / `setShowDataQuality(enabled)`
- `scrollToLive()` / `fitAll()` / `resize(w?, h?)`
- `on(event, cb)` → unsubscribe (`'crosshair' | 'gap' | 'revised' | 'backfilled' | 'rangeSelect' | 'viewChange' | 'stats'`)
- `getStats()` / `getVisibleRange()` / `destroy()`

---

## Architecture

```text
            ┌──────────────── platform/web (DOM only here) ────────────────┐
 host app → │ createChart(): canvases, ResizeObserver, pointer/wheel/keys,  │
            │ rAF scheduler, stale timer. Translates input → model commands │
            └───────────────┬───────────────────────────────┬──────────────┘
                            │ commands / events               │ SceneModel (plain data)
            ┌───────────────▼──────────────┐   ┌─────────────▼──────────────┐
            │ core/ (pure TS, NO DOM types) │   │ render/canvas/             │
            │ ChartModel                    │──▶│ CanvasRenderer.paint(scene)│
            │  ├ FeedGuard (dedupe/order/gap)│  │ (only file that knows ctx2d)│
            │  ├ SeriesStore (typed arrays) │   └────────────────────────────┘
            │  ├ Aggregator (tick→bar, TF)  │
            │  ├ TimeScale / PriceScale     │   Flutter port: rewrite only the
            │  ├ RangeStats                 │   two right/top boxes; core maps 1:1
            │  └ buildScene() → SceneModel  │   to Dart (Float64List, classes).
            └───────────────────────────────┘
```

- See [docs/PORTING.md](docs/PORTING.md) for the Dart/Flutter mapping.
- See [docs/DECISIONS-LOG.md](docs/DECISIONS-LOG.md) for bugs caught and architectural decisions.

---

## Why These Features

- **W1 — Honest Candles (Provenance & Feed Health):** Every base bar carries a provenance bitmask (`HISTORY | LIVE | REVISED | BACKFILLED`) plus a per-bar `Uint16Array` late-tick counter. Gaps are first-class hatched slots (`"no data · Xm"`), reconnect backfills render as shaded bands, and an in-chart feed-health pill shows `● Live` / `◐ Stale Xs` / `○ Reconnecting`.
- **W2 — Range Inspector:** Shift+drag (desktop) or long-press+drag (touch) selects a time range, computing Δ abs/%, high/low, max drawdown/run-up, realised volatility (base and timeframe-scaled), VWAP, volume, and data quality inside `src/core/range-stats.ts`. Ranges can be adjusted via edge handles and pinned (up to 5) across zoom, pan, and timeframe switches.
- **What we deliberately left out:** Drawing tools (Fibonacci/trendlines), indicator libraries, WebGL (Canvas2D + LOD is ample and keeps the Flutter port clean), SVG/DOM per candle, candle tween animations, Web Worker aggregation, and multi-pane layouts.

---

## Edge-Case Update Rules (`FeedGuard`)

| Case | Rule | Provenance / Stats |
|---|---|---|
| Invalid tick/bar | Non-finite, `price <= 0`, `size < 0`, or `high < low` | Dropped; `stats.invalid++` |
| Wrong / missing symbol | Active symbol set and `symbol !== activeSymbol` | Dropped; `stats.wrongSymbol++` |
| Duplicate tick | Seen in 4,096-entry ring (`id ?? t\|price\|size`) | Dropped; `stats.duplicates++` |
| `b > last` | Append new bar; if `b - last > I`, register gap `[last+I, b-I]` | `LIVE`; `stats.gapsOpened++`, emit `'gap'` |
| `b == last` or existing `b < last` | Merge OHLCV using `firstTickT` / `lastTickT`; if `b < last`, mark revised | `REVISED`, `lateCount++`, `stats.late++`, emit `'revised'` |
| Missing `b < last` (inside gap) | Insert bar and shrink or split overlapping gap | `LIVE \| REVISED`, `stats.late++`, emit `'revised'` |
| `b < oldest` | Older than retained window | Dropped; `stats.tooOld++` |
| `mergeHistory(bars)` | Authoritative replace for closed bars; live bucket keeps `max(high)`, `min(low)`, live `close`, `max(volume)` | `BACKFILLED`, removes covered gaps, emit `'backfilled'` |

---

## Data Hygiene & Honest Limits

- **API keys never reach the browser:** `TWELVEDATA_API_KEY` lives only in `.env.local` (gitignored) and is read exclusively by `server/td-proxy.mjs`. The browser only talks to local `/td/history` and `/td/ws` endpoints.
- Raw series live in closure-private typed arrays (`#private` fields) inside the chart instance — no globals, no `data-*` attributes, no hidden DOM tables.
- Only the visible window is processed into a `SceneModel`, which contains pixel coordinates rather than raw records.
- **Honest limit:** Anything delivered to a browser can be read by its user (DevTools, network tab, memory). Real data protection requires server-side entitlements, delayed/partial feeds, rate limiting, and optional watermarks.
- **Known limitation:** When `mergeHistory` merges a history snapshot for a partial live bar and subsequent ticks arrive without server trade IDs, volume on that live bar can be double-counted between the snapshot and subsequent ticks.

---

## License

MIT — see [LICENSE](LICENSE).
