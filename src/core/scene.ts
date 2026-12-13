// SceneModel plain-data types describing what the renderer draws in pixel coordinates.

export type ThemeMode = 'dark' | 'light';

export interface PlotRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface GridLines {
  h: number[];
  v: number[];
}

export interface GapView {
  x0: number;
  x1: number;
  label: string;
}

export interface BandView {
  x0: number;
  x1: number;
  label: string;
  faded: boolean;
}

export interface FeedHealthView {
  status: 'live' | 'stale' | 'reconnecting' | 'disconnected';
  label: string;
}

export interface MarkerView {
  x: number;
  y: number;
  kind: 'revised' | 'backfilled';
}

export interface PriceLabelView {
  y: number;
  text: string;
}

export interface TimeLabelView {
  x: number;
  text: string;
}

export interface LastPriceView {
  y: number;
  text: string;
  stale: boolean;
  countdown: string;
  isUp: boolean;
}

export interface CrosshairView {
  x: number;
  y: number;
  priceText: string;
  timeText: string;
}

export interface LegendView {
  symbol: string;
  timeframe: string;
  timeText: string;
  open: string;
  high: string;
  low: string;
  close: string;
  volume: string;
  provenanceText: string;
  isUp: boolean;
}

export interface RangeView {
  id: number;
  x0: number;
  x1: number;
  fromTime: number;
  toTime: number;
  pinned: boolean;
  liveEdge: boolean;
  deltaAbs: number;
  deltaPct: number;
  high: number;
  low: number;
  maxDrawdownPct: number;
  maxRunupPct: number;
  volatility: number;
  volatilityTf: number;
  vwap: number;
  totalVolume: number;
  bars: number;
  gaps: number;
  revisedBars: number;
  backfilledBars: number;
}

export interface BaseScene {
  width: number;
  height: number;
  plot: PlotRect;
  theme: ThemeMode;
  grid: GridLines;
  /** Stride 7: x, wBody, yOpen, yClose, yHigh, yLow, flagsAndDir */
  candles: Float32Array;
  /** Stride 3: x, w, yTop */
  volumes: Float32Array;
  /** Stride 3: x, yHigh, yLow (present when spacing < 2) */
  lodLines?: Float32Array;
  gaps: GapView[];
  bands: BandView[];
  markers: MarkerView[];
  priceLabels: PriceLabelView[];
  timeLabels: TimeLabelView[];
  lastPrice?: LastPriceView;
  feedHealth?: FeedHealthView;
  showDataQuality: boolean;
  newSinceDetached: number;
  followLive: boolean;
}

export interface OverlayScene {
  width: number;
  height: number;
  plot: PlotRect;
  theme: ThemeMode;
  crosshair?: CrosshairView;
  legend?: LegendView;
  ranges: RangeView[];
}

export interface SceneModel extends BaseScene {
  crosshair?: CrosshairView;
  legend?: LegendView;
  ranges: RangeView[];
}
