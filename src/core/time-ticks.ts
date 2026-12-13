// Time-axis label step ladder and UTC/offset timestamp formatting.

import type { TimeLabelView } from './scene';
import { TimeScale } from './time-scale';

export const TIME_STEP_LADDER_MS: readonly number[] = [
  60_000,       // 1m
  300_000,      // 5m
  900_000,      // 15m
  1_800_000,    // 30m
  3_600_000,    // 1h
  7_200_000,    // 2h
  14_400_000,   // 4h
  21_600_000,   // 6h
  43_200_000,   // 12h
  86_400_000,   // 1D
  604_800_000,  // 1W
];

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAY_MS = 86_400_000;
const DEFAULT_MIN_LABEL_SPACING_PX = 80;

/** Choose the smallest step in the ladder whose labels are >= minSpacingPx apart. */
export function chooseTimeStepMs(
  pxPerMs: number,
  minSpacingPx = DEFAULT_MIN_LABEL_SPACING_PX,
): number {
  if (!Number.isFinite(pxPerMs) || pxPerMs <= 0) {
    return TIME_STEP_LADDER_MS[TIME_STEP_LADDER_MS.length - 1];
  }
  for (let i = 0; i < TIME_STEP_LADDER_MS.length; i++) {
    const step = TIME_STEP_LADDER_MS[i];
    if (step * pxPerMs >= minSpacingPx) {
      return step;
    }
  }
  return TIME_STEP_LADDER_MS[TIME_STEP_LADDER_MS.length - 1];
}

export function formatTimeTick(
  utcMs: number,
  timezoneOffsetMin: number,
  showDate: boolean,
): string {
  const localMs = utcMs + timezoneOffsetMin * 60_000;
  const d = new Date(localMs);
  if (showDate) {
    const mon = MONTHS[d.getUTCMonth()];
    const day = String(d.getUTCDate()).padStart(2, '0');
    return `${mon} ${day}`;
  }
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function formatFullTime(utcMs: number, timezoneOffsetMin = 0): string {
  const localMs = utcMs + timezoneOffsetMin * 60_000;
  const d = new Date(localMs);
  const mon = MONTHS[d.getUTCMonth()];
  const day = String(d.getUTCDate()).padStart(2, '0');
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${mon} ${day} ${hh}:${mm}`;
}

export function buildTimeTicks(
  scale: TimeScale,
  timezoneOffsetMin = 0,
  minSpacingPx = DEFAULT_MIN_LABEL_SPACING_PX,
): TimeLabelView[] {
  const pxPerMs = scale.spacing / scale.tfMs;
  const stepMs = chooseTimeStepMs(pxPerMs, minSpacingPx);
  const offsetMs = timezoneOffsetMin * 60_000;

  const tLeft = scale.L(scale.plotLeft) * scale.tfMs;
  const tRight = scale.rightL * scale.tfMs;
  if (!Number.isFinite(tLeft) || !Number.isFinite(tRight) || tRight <= tLeft) {
    return [];
  }

  const firstLocal = Math.ceil((tLeft + offsetMs) / stepMs) * stepMs;
  const labels: TimeLabelView[] = [];
  let prevDay = -1;

  for (let localT = firstLocal; localT - offsetMs <= tRight; localT += stepMs) {
    const utcT = localT - offsetMs;
    const x = scale.x(scale.timeToL(utcT));
    if (x < scale.plotLeft || x > scale.plotRight) continue;

    const currentDay = Math.floor(localT / DAY_MS);
    const isDayBoundary =
      stepMs >= DAY_MS || (prevDay !== -1 && currentDay !== prevDay) || localT % DAY_MS === 0;
    prevDay = currentDay;

    labels.push({
      x,
      text: formatTimeTick(utcT, timezoneOffsetMin, isDayBoundary),
    });
  }

  return labels;
}
