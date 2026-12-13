// Core domain types: Bar, Tick, Interval, Provenance flags, Gap, and chart events.

export interface Bar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  version?: number;
  symbol?: string;
}

export interface Tick {
  t: number;
  price: number;
  size: number;
  id?: string;
  symbol?: string;
}

export const Provenance = {
  NONE: 0,
  HISTORY: 1,
  LIVE: 2,
  REVISED: 4,
  BACKFILLED: 8,
} as const;

export type ProvenanceFlags = number;

export interface Gap {
  from: number;
  to: number;
}

export interface FeedStats {
  received: number;
  duplicates: number;
  late: number;
  invalid: number;
  tooOld: number;
  wrongSymbol: number;
  gapsOpened: number;
  gapsFilled: number;
  backfilledBars: number;
}

export type ConnectionState = 'connected' | 'reconnecting' | 'disconnected';

export type Interval = '1m' | '5m' | '15m' | '1h' | '4h' | (string & {});

export const TIMEFRAME_MS: Record<string, number> = {
  '1m': 60_000,
  '5m': 300_000,
  '15m': 900_000,
  '1h': 3_600_000,
  '4h': 14_400_000,
};

const UNIT_MS: Record<string, number> = {
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
};

/** Parse a timeframe string such as '1m', '5m', '15m', '1h', '4h' into milliseconds. */
export function parseTimeframe(tf: string): number {
  const known = TIMEFRAME_MS[tf];
  if (known !== undefined) return known;

  const match = /^(\d+)([smhd])$/.exec(tf);
  if (!match) {
    throw new Error(`Invalid timeframe: "${tf}"`);
  }
  const value = Number(match[1]);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`Invalid timeframe multiplier: "${tf}"`);
  }
  return value * UNIT_MS[match[2]];
}

export interface GapEvent {
  from: number;
  to: number;
}

export interface RevisedEvent {
  time: number;
  bar: Bar;
}

export interface BackfilledEvent {
  from: number;
  to: number;
  count: number;
}

export interface FeedGuardEvents extends Record<string, unknown> {
  gap: GapEvent;
  revised: RevisedEvent;
  backfilled: BackfilledEvent;
  stats: FeedStats;
}
