<!-- Guide for porting PulseChart core and scene model to Dart/Flutter. -->

# Porting PulseChart to Dart / Flutter

`src/core/**` has zero DOM dependencies (enforced by `tsconfig.core.json` with `lib: ["ES2020"]` and `types: []`), so every core class maps 1:1 to Dart.

| TypeScript (`pulsechart`) | Dart / Flutter |
|---|---|
| `core/*` classes (`SeriesStore`, `FeedGuard`, `Aggregator`, `TimeScale`, `PriceScale`, `ChartModel`, `RangeStats`) | Identical Dart classes |
| `Float64Array`, `Float32Array`, `Uint8Array`, `Uint16Array` | `Float64List`, `Float32List`, `Uint8List`, `Uint16List` |
| `Emitter<Events>` | `StreamController.broadcast()` or callback `Set` returning a cancel closure |
| `SceneModel` / `BaseScene` / `OverlayScene` | Immutable plain Dart data classes |
| `CanvasRenderer.paintBase` / `paintOverlay` | `CustomPainter.paint(Canvas canvas, Size size)` iterating the scene |
| `gestures.ts` (Pointer Events) | `GestureDetector` / `ScaleGestureRecognizer` calling the same `ChartModel` commands |
| `RenderScheduler` (`requestAnimationFrame`) | `markNeedsPaint()` / `Ticker` |
| `destroy()` | `dispose()` |

## Notes for Porting

1. **Typed-array retention:** `SeriesStore.dropOldest(count)` uses `copyWithin(0, count, end)`. In Dart, use `list.setRange(0, end - count, list, count)` on `Float64List` / `Uint8List` / `Uint16List`.
2. **Text measurement:** `ChartModel.buildBaseScene` takes an injected `measureText(String) -> double` callback. In Flutter, pass a helper backed by `TextPainter.width`.
3. **Two-layer painting:** Keep `BaseScene` and `OverlayScene` separate so pointer hover only repaints the overlay `CustomPainter` without rebuilding or repainting candles.
