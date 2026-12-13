# PulseChart Decisions Log

## Bug we caught: cross-symbol contamination from delayed ticks

- **Cause:** When switching from `BTC-USD` (~42,500) to `ETH-USD` (~2,450) with out-of-order chaos enabled, a delayed `BTC-USD` tick (and potentially an in-flight `BTC-USD` history response) arrived after the switch and was merged into the active `ETH-USD` series as a late/revised tick, blowing up the price scale.
- **Fix at 4 layers (defence in depth):**
  1. **Core (`types.ts`, `feed-guard.ts`, `chart-model.ts`):** Added optional `symbol` to `Tick` and `Bar`, `wrongSymbol` counter to `FeedStats`, symbol validation in `FeedGuard.pushTick`/`pushBar`, and full state reset (store, gaps, dedupe ring, aggregator caches, bands, ranges, stats) in `ChartModel.setSeries()` when the symbol changes.
  2. **Server (`server/mock-server.mjs`):** Tagged every tick with `symbol` and cleared all pending delayed out-of-order timers on `subscribe` (symbol change), `unsubscribe`, and socket `close`.
  3. **Client feeds (`demo/ws-feed.ts`, `demo/simulated-feed.ts`):** Dropped any tick whose `symbol` does not match the active symbol, cancelled pending delayed timers on `setSymbol()`, and aborted in-flight `fetchHistory` requests via `AbortController`.
  4. **Demo UI (`demo/main.ts`):** Exposed `wrongSymbol` in the live Feed Stats panel.
- **Test:** [symbol-isolation.test.ts](file:///Users/shyamganeshs/Documents/project/Pulsechat/tests/symbol-isolation.test.ts) verifies core rejection + `wrongSymbol` counting, full `setSeries()` reset, and ignoring stale `fetchHistory` responses after `setSymbol()`.
