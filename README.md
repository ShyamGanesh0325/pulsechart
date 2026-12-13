# PulseChart

> A lean, framework-agnostic, real-time financial charting engine.  
> Zero runtime dependencies. Pure-TS core with no DOM, a Canvas2D renderer, and a thin web host.  
> Designed so the core can be ported line-for-line to Dart/Flutter.

![demo](docs/demo.gif)

---

## Judge quick test (2 minutes)

```bash
npm i
cp .env.example .env.local   # Optional: add TWELVEDATA_API_KEY for live data
npm run server               # Single server on :8787 (Mock + Twelve Data /td/* routes)
npm run dev                  # Vite demo on http://localhost:5173
```

Open `http://localhost:5173` and run through this checklist:

1. Switch **Source** to **Mock (chaos)** (if Twelve Data is active).
2. Set **Duplicate %** to `30%` and **Out-of-order %** to `50%`.
3. Click **Drop a minute**, then click **Kill connection**.
4. Watch **Feed Stats** (`duplicates`, `late`, `gapsOpened`, `gapsFilled`, `backfilledBars`), the hatched gap slot, the shaded reconnect band, and `REVISED` dot markers.
5. **Shift+drag** a range on the chart → click **📌 Pin** → switch timeframe (`1m` → `5m` → `15m` → `4h`) and confirm the pinned range stays anchored in time.
6. Click **Destroy** → verify the active resource counter returns to baseline (`res: 0` chart resources); click **Recreate**, then **Stress: create/destroy ×100** to confirm zero leaks.

## Quick Start

```bash
npm install
cp .env.example .env.local   # Optional: add TWELVEDATA_API_KEY for live Twelve Data
npm run server               # Starts unified server (mock + /td/*) on :8787
npm run dev                  # Starts Vite demo on :5173 (auto-falls back to SimulatedFeed if :8787 is down)
```

### Using Twelve Data (Live Market Data)

1. Copy `.env.example` to `.env.local` and set your API key:
   ```bash
   cp .env.example .env.local
   # edit .env.local: TWELVEDATA_API_KEY=your_key_here
   ```
2. Start the server and the Vite demo (one server, one port):
   ```bash
   npm run server   # Automatically loads .env.local if present (alias: npm run server:td)
   npm run dev      # Demo detects /td/health keyConfigured:true and defaults to Twelve Data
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

### Feature choices

| Feature | User pain (with source) | Why chosen | What we rejected instead |
|---|---|---|---|
| FeedGuard (dedupe, out-of-order merge, gap tracking) | TradingView Advanced Charts raises `putToCacheNewBar: time violation` on older bars; Lightweight Charts throws on duplicate/unordered timestamps and hides whitespace gaps (#1526, #1605) | Makes edge-case data correctness first-class and visible | Pushing dedupe/ordering onto the host app or silently dropping/bridging gaps |
| Follow-live without viewport jumps + `⇥ Live (+N)` | Lightweight Charts #1521: incoming bars shift the timescale while the user is scrolled back in history | Preserves user context while keeping live return one click away | Auto-scrolling on every tick or freezing incoming updates |
| W1: Honest Candles (provenance flags + feed-health pill) | Incumbent charts render history, live, revised, and backfilled candles identically | Exposes data quality (`HISTORY \| LIVE \| REVISED \| BACKFILLED`) directly on the chart | Hiding data corrections or failing silently on stale feeds |
| W2: Range Inspector (drawdown, vol, VWAP, quality) | Traders export to spreadsheets for drawdown, realised volatility, and VWAP beyond TradingView's basic delta tool | Pure `core/range-stats.ts` analytics with time-anchored pinning and live-edge updates | Full drawing-tool suite (Fibonacci, trendlines) that steals reliability budget |
| Canvas2D + LOD + 2-layer scheduler | SVG/DOM per candle (D3) puts raw data in DOM and slows down; WebGL adds context-loss complexity | ~60fps streaming with zero DOM data nodes and 1:1 Flutter `CustomPainter` portability | WebGL, SVG, candle tween animations (reads as lag/flicker), Web Worker aggregation |

### What we tried, what failed, what we changed

- **Cross-symbol contamination (`BTC-USD` → `ETH-USD`):** The first fix only checked `tick.symbol` when `tick.symbol !== undefined`, so untagged ticks slipped through with `wrongSymbol = 0`. We changed `FeedGuard` to require `tick.symbol === activeSymbol` positively, added per-subscription `subGen` generation tokens in the server and client feeds, and aborted in-flight history fetches via `AbortController` ([DECISIONS-LOG.md](docs/DECISIONS-LOG.md)).
- **Base / overlay canvas split:** Rendering crosshair and hover legend on a single canvas forced full candle repaints on every pointer move. Splitting into stacked `base` and `overlay` canvases with a dirty-flag rAF scheduler keeps `base` frame counts flat during hover.
- **Range stats card moved from Canvas to DOM:** Canvas-drawn Pin/Remove buttons conflicted with pointer pan/drag hit-testing and had tiny touch targets. Moving the card into a `pointer-events: none` DOM overlay (`pointer-events: auto` on cards with `stopPropagation()`) gave reliable `28px+` `<button>` targets while keeping canvas grip pills for `ew-resize` edge dragging.
- **Key-hiding Twelve Data proxy:** Exposing `TWELVEDATA_API_KEY` in browser requests leaks credentials in DevTools. `server/td-proxy.mjs` keeps the key in `.env.local` on Node, caches `/td/history` for 15s (8s per-symbol cooldown), and relays a single upstream WebSocket.

**What we deliberately left out:** Drawing tools (Fibonacci/trendlines), indicator libraries, WebGL, SVG/DOM per candle, candle tween animations, Web Worker aggregation, and multi-pane layouts.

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
