// Range Inspector (W2) analytics: delta, drawdown, run-up, realised volatility, VWAP, and quality.

import type { SeriesStore } from './series-store';
import { Provenance, type Gap } from './types';

export interface RangeStats {
  fromTime: number;
  toTime: number;
  firstOpen: number;
  lastClose: number;
  deltaAbs: number;
  deltaPct: number;
  high: number;
  highTime: number;
  low: number;
  lowTime: number;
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

export function computeRangeStats(
  baseStore: SeriesStore,
  gaps: readonly Gap[],
  fromTime: number,
  toTime: number,
  baseInterval = 60_000,
  tfMs = baseInterval,
): RangeStats {
  const t0 = Math.min(fromTime, toTime);
  const t1 = Math.max(fromTime, toTime);

  const empty: RangeStats = {
    fromTime: t0,
    toTime: t1,
    firstOpen: 0,
    lastClose: 0,
    deltaAbs: 0,
    deltaPct: 0,
    high: 0,
    highTime: t0,
    low: 0,
    lowTime: t0,
    maxDrawdownPct: 0,
    maxRunupPct: 0,
    volatility: 0,
    volatilityTf: 0,
    vwap: 0,
    totalVolume: 0,
    bars: 0,
    gaps: countGapSlots(gaps, t0, t1, baseInterval),
    revisedBars: 0,
    backfilledBars: 0,
  };

  if (baseStore.length === 0) return empty;

  const rawStart = baseStore.indexOf(t0);
  const startIdx = rawStart >= 0 ? rawStart : -rawStart - 1;
  if (startIdx >= baseStore.length || baseStore.timeAt(startIdx) > t1) {
    return empty;
  }

  let endIdx = startIdx;
  while (endIdx + 1 < baseStore.length && baseStore.timeAt(endIdx + 1) <= t1) {
    endIdx++;
  }

  const firstOpen = baseStore.openAt(startIdx);
  const lastClose = baseStore.closeAt(endIdx);
  const deltaAbs = lastClose - firstOpen;
  const deltaPct = firstOpen > 0 ? (deltaAbs / firstOpen) * 100 : 0;

  let high = -Infinity;
  let highTime = baseStore.timeAt(startIdx);
  let low = Infinity;
  let lowTime = baseStore.timeAt(startIdx);

  let runningPeak = -Infinity;
  let runningTrough = Infinity;
  let maxDrawdownPct = 0;
  let maxRunupPct = 0;

  let pvSum = 0;
  let totalVolume = 0;
  let revisedBars = 0;
  let backfilledBars = 0;

  const logReturns: number[] = [];
  let prevClose = 0;

  for (let i = startIdx; i <= endIdx; i++) {
    const t = baseStore.timeAt(i);
    const h = baseStore.highAt(i);
    const l = baseStore.lowAt(i);
    const c = baseStore.closeAt(i);
    const v = baseStore.volumeAt(i);
    const flags = baseStore.flagsAt(i);

    if (h > high) {
      high = h;
      highTime = t;
    }
    if (l < low) {
      low = l;
      lowTime = t;
    }

    const o = baseStore.openAt(i);
    if (c >= o) {
      // Up bar path: low precedes high
      if (runningPeak > 0) {
        const dd = ((runningPeak - l) / runningPeak) * 100;
        if (dd > maxDrawdownPct) maxDrawdownPct = dd;
      }
      if (l < runningTrough) runningTrough = l;
      if (runningTrough > 0) {
        const ru = ((h - runningTrough) / runningTrough) * 100;
        if (ru > maxRunupPct) maxRunupPct = ru;
      }
      if (h > runningPeak) runningPeak = h;
    } else {
      // Down bar path: high precedes low
      if (runningTrough > 0) {
        const ru = ((h - runningTrough) / runningTrough) * 100;
        if (ru > maxRunupPct) maxRunupPct = ru;
      }
      if (h > runningPeak) runningPeak = h;
      if (runningPeak > 0) {
        const dd = ((runningPeak - l) / runningPeak) * 100;
        if (dd > maxDrawdownPct) maxDrawdownPct = dd;
      }
      if (l < runningTrough) runningTrough = l;
    }

    const typical = (h + l + c) / 3;
    pvSum += typical * v;
    totalVolume += v;

    if ((flags & Provenance.REVISED) !== 0) revisedBars++;
    if ((flags & Provenance.BACKFILLED) !== 0) backfilledBars++;

    if (i > startIdx && prevClose > 0 && c > 0) {
      logReturns.push(Math.log(c / prevClose));
    }
    prevClose = c;
  }

  const volatility = stdevSample(logReturns);
  const tfRatio = baseInterval > 0 ? Math.max(1, tfMs / baseInterval) : 1;
  const volatilityTf = volatility * Math.sqrt(tfRatio);
  const vwap = totalVolume > 0 ? pvSum / totalVolume : 0;

  return {
    fromTime: t0,
    toTime: t1,
    firstOpen,
    lastClose,
    deltaAbs,
    deltaPct,
    high,
    highTime,
    low,
    lowTime,
    maxDrawdownPct,
    maxRunupPct,
    volatility,
    volatilityTf,
    vwap,
    totalVolume,
    bars: endIdx - startIdx + 1,
    gaps: countGapSlots(gaps, t0, t1, baseInterval),
    revisedBars,
    backfilledBars,
  };
}

function stdevSample(values: number[]): number {
  const n = values.length;
  if (n < 2) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) sum += values[i];
  const mean = sum / n;
  let sq = 0;
  for (let i = 0; i < n; i++) {
    const d = values[i] - mean;
    sq += d * d;
  }
  return Math.sqrt(sq / (n - 1));
}

function countGapSlots(
  gaps: readonly Gap[],
  t0: number,
  t1: number,
  baseInterval: number,
): number {
  if (baseInterval <= 0 || gaps.length === 0) return 0;
  const startBucket = Math.ceil(t0 / baseInterval) * baseInterval;
  const endBucket = Math.floor(t1 / baseInterval) * baseInterval;
  if (startBucket > endBucket) return 0;

  let count = 0;
  for (let i = 0; i < gaps.length; i++) {
    const g = gaps[i];
    if (g.to < startBucket) continue;
    if (g.from > endBucket) break;
    const ovFrom = Math.max(g.from, startBucket);
    const ovTo = Math.min(g.to, endBucket);
    if (ovFrom <= ovTo) {
      count += Math.floor((ovTo - ovFrom) / baseInterval) + 1;
    }
  }
  return count;
}
