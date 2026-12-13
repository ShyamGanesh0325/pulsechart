# PulseChart: Specification & Design Decisions

> A lean, framework-agnostic, real-time financial charting engine.
> Zero charting dependencies. Pure-TS core with no DOM, a Canvas2D renderer, and a thin web host.
> Designed so the core can be ported line-for-line to Dart/Flutter.

This file is the **single source of truth**. Every implementation step must follow it.
If code and spec disagree, fix the code or update this spec with a reason.

---

## 1. Research summary: what users actually fight with

We studied TradingView (Advanced Charts + Lightweight Charts), Highcharts Stock, ECharts, uPlot, amCharts and D3.

| Tool | What works | Where users hit friction (evidence) |
|---|---|---|
| TradingView Advanced Charts | Best-in-class UX, gestures, measure tool | Datafeed may only update the **last** bar or append a newer one. Updating an older bar raises a `putToCacheNewBar: time violation`, so the host must reset the cache and redraw (TV datafeed docs). Late or out-of-order data is the integrator's problem. |
| Lightweight Charts | Small, fast Canvas, plugins | Throws on duplicate or unordered timestamps, a recurring Stack Overflow and GitHub topic. **Issue #1521:** adding bars while the user is scrolled makes the timescale jump one bar. Whitespace (gap) handling is awkward (#1526, #1605). Vertical page scroll is captured on touch devices. |
| Highcharts Stock | `dataGrouping`: OHLC union aggregation by pixel width | Heavy, commercial licence; grouping is implicit, so users can't tell what a candle represents. |
| uPlot | Fastest cold start and cursor, ~45 KB, columnar arrays | The author says it "can only get you so far" for 60 fps massive streaming. Line-first; candles are a demo plugin. Minimal UX. |
| ECharts | Huge feature set, good streaming | Big bundle, option-object soup, generic (not trading-first). |
| amCharts | Polished | ~600 KB to over 1 MB and slow cold start in uPlot's benchmark. |
| D3 | Total flexibility | A toolkit, not a chart. SVG is one DOM node per candle, so it is slow and puts data in the DOM. |

**What we take away from this:**
1. **Data correctness at the edges** (late, duplicate and missing data, reconnects) is where real-time charts break. Incumbents push this onto the integrator or silently hide it.
2. **Viewport stability** matters: no jumps when data arrives while the user is looking at history.
3. **Measurement** is the analytical action traders do most. TradingView's measure tool gives price and time deltas, and users keep asking for more (risk, volatility, drawdown).
4. **Columnar typed arrays** (uPlot's lesson) and **OHLC union aggregation** (Highcharts' lesson) are the right primitives.

---

## 2. Product decisions

### 2.1 What we build (core, done reliably)
| Feature | Why it earns its place |
|---|---|
| Candlesticks + volume histogram (bottom 20% band) | The baseline trading view. Volume confirms moves. |
| History + live stream with **tick→bar aggregation** | The task's main requirement. Accepts raw ticks *or* bar updates. |
| **Feed guard:** dedupe, out-of-order merge, gap detection, reconnect backfill | Judged explicitly. Turned into a visible feature (W1). |
| Pan (drag, horizontal wheel, ←/→), zoom (wheel, pinch, +/−) anchored at the cursor or pinch centre | Universal expectation. Anchoring keeps the user's point of interest still. |
| **Follow-live with no jump** + "⇥ Live (+N)" button | Fixes LWC #1521. If you scrolled away, new data never moves your view. |
| Crosshair snapping to candles + OHLCV legend (top-left, not a floating box) | The legend never covers candles. Works on touch (long-press). |
| Timeframes 1m / 5m / 15m / 1h / 4h **derived from base bars** | One source of truth, instant switching, no refetch. The view stays centred on the same *time*. |
| Auto price scale with **label-width hysteresis** | No layout jumps when price goes from 99.9 to 100.1. |
| Live price line + label + bar-close countdown | Tells you where price is and how long until the bar closes. |
| Light/dark theme, keyboard support, DPR-crisp lines | Cheap, and it makes the chart feel professional. |
| `destroy()` that provably removes everything | Judged explicitly. The demo shows live counters dropping to 0. |

### 2.2 Original capabilities ("go beyond TradingView")

#### W1: Honest Candles (data provenance and feed health)
**Problem:** Every chart we studied draws a candle the same way whether it came from clean history, a live stream, a late correction, or a post-reconnect backfill. Missing intervals are either silently compressed or bridged. Traders cannot tell when the chart is lying.

**What we built:**
- Every base bar carries a **provenance bitmask**: `HISTORY | LIVE | REVISED (changed by a late tick) | BACKFILLED`.
- **Gaps are first-class:** a missing interval is drawn as a hatched empty slot with a label (e.g. "no data · 3m"). It is never bridged or collapsed. The host gets a `gap` event so it can backfill.
- **Reconnect windows** are drawn as a subtle shaded band ("reconnected · 42 bars backfilled").
- Revised candles get a small dot marker. The crosshair legend shows provenance in words ("live · revised by 2 late ticks").
- **Feed-health pill:** `● Live` / `◐ Stale 7s` (no tick for more than 3× the expected rate) / `○ Reconnecting`. The live price line dims when stale. Counters for duplicates dropped, late ticks merged, gaps, and backfilled bars.

**Why it fits:** it uses the same feed-guard engine the judges test, so the edge-case handling becomes *visible value* instead of hidden plumbing.

#### W2: Range Inspector (measure that actually analyses)
**Problem:** Measure tools give Δprice / Δtime / bar count. Analysts then export to a spreadsheet to get drawdown, volatility or VWAP.

**What we built:**
- Shift+drag (desktop) or long-press then drag (touch) selects a time range.
- The panel shows: Δ abs and Δ%, high/low, **max drawdown and max run-up inside the range**, **realised volatility** (stdev of log returns per bar), **VWAP**, total volume, bars, and **data quality inside the range** (gaps, revised and backfilled bars, linked to W1).
- **Pin** a range: it stays drawn and is stored in *time*, not index, so it survives zoom, pan and timeframe switches. A range touching the live edge **updates live**.
- All maths lives in pure `core/range-stats.ts`, so it is testable and portable.

#### W3 (stretch, only if time remains): Rebase to %
Click "%" and pick any candle. The price axis becomes % change from that candle's close, so moves since an event (news, open, entry) can be compared at a glance. TradingView's percentage scale anchors to the first *visible* bar, which shifts as you pan.

### 2.3 What we deliberately left out (and why)
| Rejected | Reason |
|---|---|
| Drawing tools (Fibonacci, trendlines…) | Broad, clutter-prone, and would steal time from reliability. W2 covers the most common "measure" need. |
| Indicator library | Not the brief. The scene model makes overlays easy to add later. |
| WebGL | At ~1 event/s and up to tens of thousands of bars, Canvas2D plus LOD is ample. WebGL adds context-loss handling and harms the Flutter port. |
| SVG / DOM per candle | Slow, and it puts raw data into DOM nodes (a data-hygiene failure). |
| Candle tween animations | Animating a value that changes every second reads as flicker or lag. We update instantly. |
| Web Worker for aggregation | Data rate is low. A worker adds messaging and cleanup surface. Documented as future work for high-rate feeds. |
| Multiple panes and indicators below | Scope. The architecture supports it (each pane = price scale + scene). |

---

## 3. Architecture

```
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

**Enforced, not just claimed:** `tsconfig.core.json` compiles `src/core/**` with `"lib": ["ES2020"]` and **no DOM lib**. Any `window`, `document` or `HTMLElement` in the core is a compile error. Core unit tests run in plain Node (no jsdom).

### 3.1 Folder layout
```
src/
  core/
    types.ts          Bar, Tick, Interval, Provenance flags, Gap, events
    emitter.ts        tiny typed event emitter (returns unsubscribe fn)
    series-store.ts   columnar typed-array store
    feed-guard.ts     dedupe ring, ordering rules, gap tracking, stats
    aggregator.ts     tick→base bar; base→timeframe resample (incremental)
    time-scale.ts     logical index ↔ pixel, pan/zoom/follow-live, TF anchor
    price-scale.ts    autoscale, padding, nice ticks, hysteresis, % mode
    time-ticks.ts     time-axis label step ladder + formatting (UTC/offset)
    range-stats.ts    W2 maths
    scene.ts          SceneModel types (what to draw, in pixels)
    chart-model.ts    orchestrates all of the above; buildScene(width,height)
  render/canvas/
    canvas-renderer.ts
  platform/web/
    create-chart.ts   public API
    gestures.ts       Pointer Events → pan / pinch / long-press / shift-drag
    scheduler.ts      dirty-flag rAF scheduler
  index.ts            exports createChart + core types
demo/                 index.html, main.ts, ws-feed.ts, simulated-feed.ts, chaos panel
server/               mock-server.mjs (ws), history generator
tests/                vitest, node environment, core only
docs/                 SPEC.md (this), PORTING.md
```

### 3.2 Data structures (portable)
**SeriesStore**: columnar, sorted ascending by time:
```
time: Float64Array   open, high, low, close, volume: Float64Array
firstTickT, lastTickT: Float64Array   // for correct open/close under late ticks
flags: Uint8Array                      // provenance bitmask
length, capacity                       // capacity doubles; maxBars retention
```
- `indexOf(t)`: binary search, returns index or `-(insertionPoint+1)`.
- `insertAt(i, …)`: `copyWithin` shift (rare: only late bars that fill a gap).
- Retention: when `length > maxBars` (default 50 000), drop the oldest 10% in one `copyWithin` (amortised, no per-tick shift). **Memory is bounded.**
- Dart mapping: `Float64List`, `Uint8List`, same methods.

**Gaps**: a sorted array of `{from, to}` (bucket times, inclusive), merged and split as bars arrive.

**Dedupe ring**: a `Set<string>` + a fixed-size `string[]` ring (default 4096). When full, evict the oldest key from the set. Bounded memory.

### 3.3 Update rules (the contract)
Base interval `I` (default 60 000 ms). Bucket `b = floor(t / I) * I`. `last` = last bar time.

**Tick `{t, price, size, id?}`**
1. Validate: finite `t`, `price > 0`, `size >= 0`. Otherwise `stats.invalid++` and drop.
2. Key = `id ?? \`${t}|${price}|${size}\``. If seen, `stats.duplicates++` and drop.
3. If `b > last`: **append** bar `o=h=l=c=price, v=size, firstTickT=lastTickT=t, flags=LIVE`. If `b - last > I`, register a gap `[last+I, b-I]` and emit `gap`.
4. If `b == last`, or `b < last` and a bar exists at `b`: **merge**: `h=max, l=min, v+=size`. If `t >= lastTickT`, then `c=price, lastTickT=t`. If `t < firstTickT`, then `o=price, firstTickT=t`. If `b < last`, set `REVISED`, `stats.late++`, emit `revised`.
5. If `b < last` and no bar exists at `b` (inside a gap): **insert** the bar (`LIVE|REVISED`) and shrink or split the gap. `stats.late++`.
6. If `b` is older than the oldest retained bar: `stats.tooOld++` and drop.

**Bar update `{time, o,h,l,c,v, version?}`** (for feeds that send candles): replace the bar at `time` unless `version` < stored version. Same append/insert/gap logic as above.

**`setHistory(bars)`**: sort, dedupe by time (last wins), validate, replace everything, flags = `HISTORY`, recompute gaps, reset stats.

**`mergeHistory(bars)`** (backfill after reconnect): closed bars from history are **authoritative**. Replace existing bars, flags = `BACKFILLED`, and remove covered gaps. Exception: for the current live bucket, merge (`h=max`, `l=min`, keep the newer close). Emit `backfilled {from,to,count}`.

**Timeframe resample** (`5m`, `15m`, `1h`, `4h`): group base bars by `floor(t/TF)*TF`, using the OHLC union (first open, max high, min low, last close, sum volume, OR of flags). Cache per timeframe. On a live update, **only recompute the last affected TF bucket** (incremental); on a late or backfill update, recompute only the affected bucket(s). A TF bucket is a gap only if *all* its base slots are gaps.

### 3.4 Time scale maths
- Logical coordinate `L = t / I_tf` (float; Float64 is precise far beyond the needed range).
- View state: `rightL` (logical value at the plot's right edge), `spacing` (px per bar, clamped 1–60), `rightMarginBars` (default 5).
- `x(L) = plotRight − (rightL − L) · spacing`, and `L(x) = rightL − (plotRight − x) / spacing`.
- **Zoom at anchor x:** `La = L(x)`, set the new spacing, then `rightL = La + (plotRight − x) / spacing'`.
- **Pan:** `rightL −= dx / spacing`. Clamp so at least 3 bars stay visible.
- **Follow-live:** `followLive = true` when `rightL ≥ lastL + rightMarginBars − 0.5`. On append, if `followLive`, set `rightL += 1`; otherwise **do nothing** (no jump) and increment `newSinceDetached` for the "⇥ Live (+N)" button.
- **Timeframe switch:** remember `tCenter = time at plot centre`; after the switch, keep `spacing` and set `rightL` so that `tCenter` stays at the centre. If following live, stay following.
- **Visible range:** `[floor(L(plotLeft)) − 1, ceil(rightL) + 1]` → binary search → index range. **Only those bars are processed.**
- **LOD:** if `spacing < 2px`, collapse bars per pixel column into one min/max line.

### 3.5 Price scale
- Autoscale over *visible* bars: `[minLow, maxHigh]` padded 8% top and bottom. If the range is 0, use ±1%.
- Nice ticks: step ∈ {1, 2, 2.5, 5} × 10^k, target ~ 50 px apart.
- Decimals derived from tick step (and from data precision).
- **Hysteresis:** axis width = `max(current, measuredLabelWidth)`. It shrinks only if the label is more than 12 px narrower for 2 s. **No layout jumps.**
- Volume band: own scale, bottom 20%, max of visible volumes.
- `%` mode (W3): `value → (value / anchorClose − 1) · 100`.

### 3.6 Scene model (renderer contract)
`buildScene(w, h, dpr)` returns plain data, with no functions and no DOM:
```ts
interface SceneModel {
  width; height; plot: {x,y,w,h}; theme;
  grid: { h: number[], v: number[] };                // pixel positions
  candles: Float32Array;  // stride 7: x, wBody, yOpen, yClose, yHigh, yLow, flagsAndDir
  volumes: Float32Array;  // stride 3: x, w, yTop
  lodLines?: Float32Array; // stride 3: x, yHigh, yLow (when spacing < 2)
  gaps: {x0,x1,label}[]; bands: {x0,x1,label}[]; markers: {x,y,kind}[];
  priceLabels: {y,text}[]; timeLabels: {x,text}[];
  lastPrice?: {y,text,stale:boolean,countdown:string};
  // overlay layer (redrawn on pointer move without touching the base layer):
  crosshair?: {x,y,priceText,timeText}; legend?: {...}; ranges: RangeView[];
}
```
The Canvas renderer just paints it. A Flutter `CustomPainter` would paint the same structure.

### 3.7 Rendering and scheduling (web)
- **Two stacked canvases:** `base` (grid, volume, candles, gaps, bands, axes, last price) and `overlay` (crosshair, legend, ranges, tooltip). A pointer move redraws only the overlay, so candles are not repainted on hover.
- **Dirty-flag rAF scheduler:** `invalidate('base'|'overlay')` schedules **one** rAF if none is pending. There is no permanent loop, and the idle CPU is about 0.
- One `setInterval(1000)` drives the stale check and countdown. It is created in `createChart` and cleared in `destroy`.
- DPR: canvas size = css × dpr, with `ctx.setTransform(dpr,…)`. Use a 0.5 px offset for crisp 1 px lines. Listen for `matchMedia('(resolution: …dppx)')` changes.
- `ResizeObserver` on the container. Resize keeps the **right edge time** fixed (the view doesn't jump).
- Input: **Pointer Events** only (unified mouse/touch/pen), with `setPointerCapture`. Canvas `touch-action: none` (we own gestures inside the chart; documented trade-off: the page scrolls outside the chart). Pinch = two pointers whose distance ratio scales spacing around the centroid. Long-press (450 ms, < 6 px move) = crosshair on touch; long-press then drag = range select.
- Wheel: `deltaY` zooms, `deltaX`/Shift pans. `passive: false` only on our canvas.
- Keyboard (canvas `tabindex=0`): ← → pan, + − zoom, `Home` fit all, `End` jump to live, `Esc` clear selection.

### 3.8 Public API
```ts
import { createChart } from 'pulsechart';

const chart = createChart(container: HTMLElement, options?: {
  theme?: 'dark' | 'light';
  baseInterval?: number;            // ms, default 60_000
  timeframes?: string[];            // default ['1m','5m','15m','1h','4h']
  maxBars?: number;                 // default 50_000
  timezoneOffsetMin?: number;       // label display only; data is UTC ms
  pricePrecision?: number;          // auto if omitted
  staleAfterMs?: number;            // default 3000
});

chart.setSeries({ symbol: 'BTC-USD', name?: string });
chart.setHistory(bars: Bar[]);
chart.pushTick(tick: Tick);         // {t, price, size, id?}
chart.pushBar(bar: Bar);            // candle-level update
chart.mergeHistory(bars: Bar[]);    // backfill
chart.setConnectionState('connected' | 'reconnecting' | 'disconnected');
chart.setTimeframe('5m');
chart.resize(w?, h?);               // automatic via ResizeObserver; manual for embedded views
chart.scrollToLive(); chart.fitAll();
chart.on('crosshair' | 'gap' | 'revised' | 'backfilled' | 'rangeSelect' | 'viewChange' | 'stats', cb) → unsubscribe
chart.getStats();                   // counters (copy)
chart.getVisibleRange();            // {from, to} times
chart.destroy();                    // idempotent
```
- Inputs are **copied** into typed arrays; we never keep references to caller arrays.
- Getters return **copies**; nothing internal is exposed.
- Builds: ESM (`dist/pulsechart.js`) + IIFE (`dist/pulsechart.iife.js` → `window.PulseChart`) for plain `<script>` usage + `.d.ts`.

### 3.9 Lifecycle and `destroy()`
`destroy()` must: cancel a pending rAF, clear the interval, disconnect the ResizeObserver and the matchMedia listener, remove every DOM listener (tracked in a single `disposers: (() => void)[]` list), release pointer capture, clear emitter listeners, remove the canvases from the container, null out store references, and set `destroyed = true` (further calls become no-ops; API calls after destroy are ignored with a console warning in dev).
**Proof in the demo:** a debug counter of active listeners, timers and RAFs (incremented and decremented by the disposer helper) visibly goes to **0**. A "stress: create/destroy ×100" button runs and shows that heap and listener counts stay flat.

### 3.10 Data hygiene (and honesty)
- Raw series live in closure-private typed arrays (`#private` fields) inside the chart instance. **No globals, no `data-*` attributes, no hidden DOM tables.**
- Only the visible window is processed into a scene. The scene contains pixel coordinates, not raw records.
- **Honest limit:** anything delivered to a browser can be read by its user (DevTools, network tab, memory). Client-side code cannot protect data. Real protection = server-side entitlements, delayed or partial data, rate limiting, and optional watermarks. We state this in the README rather than pretend obfuscation is security.

---

## 4. Demo and test harness
- `server/mock-server.mjs` (Node + `ws`, dev-only dependency): random-walk ticks for BTC-USD and ETH-USD at ~1/s, with an HTTP `GET /history?symbol=&from=&to=` for history and backfill. **Chaos controls** via a WS message: duplicate %, out-of-order % (delay a tick 2–90 s), drop a minute (gap), force disconnect.
- `demo/simulated-feed.ts`: the same behaviour in-browser, so a static GitHub Pages demo works without a server.
- `demo/ws-feed.ts`: reconnect with exponential backoff and jitter (0.5 s → 8 s). On reconnect, request backfill `from = lastBarTime` and call `mergeHistory`. Calls `setConnectionState`.
- Demo UI: symbol switch, timeframe buttons, theme toggle, chaos panel, live stats panel, "Destroy / Recreate", "Stress ×100", an embedded `<iframe>` example and a plain `<script>` (IIFE) example page.
- Tests (vitest, node env): store insert and search; dedupe; late tick updates open/close correctly; gap register/split/fill; mergeHistory authority; TF resample equals brute force (property test with random data); time-scale round-trip `L(x(L)) == L`; zoom keeps the anchor fixed; follow-live doesn't move the view when detached; range-stats (drawdown, VWAP) against hand-computed values.

## 5. Porting to Flutter (summary for docs/PORTING.md)
| TS | Dart |
|---|---|
| `core/*` classes | identical classes; `Float64Array` → `Float64List` |
| `Emitter` | `StreamController.broadcast()` or the same callback list |
| `SceneModel` | same data classes |
| `CanvasRenderer` | `CustomPainter.paint(Canvas, Size)` iterating the scene |
| `gestures.ts` | `GestureDetector` / `ScaleGestureRecognizer` → same model commands |
| rAF scheduler | `markNeedsPaint` / `Ticker` |
| `destroy()` | `dispose()` |
