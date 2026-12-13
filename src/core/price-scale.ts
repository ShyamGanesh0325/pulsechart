// Price scale: autoscale, padding, nice ticks, label-width hysteresis, and % rebase mode.

import type { PriceLabelView } from './scene';

const NICE_FACTORS = [1, 2, 2.5, 5, 10] as const;
const AUTOSCALE_PADDING = 0.08;
const FLAT_PADDING_RATIO = 0.01;
const TARGET_TICK_SPACING_PX = 50;
const HYSTERESIS_SHRINK_THRESHOLD_PX = 12;
const HYSTERESIS_SHRINK_DELAY_MS = 2000;
const AXIS_LABEL_PADDING_PX = 14;
const MIN_AXIS_WIDTH_PX = 48;

export type MeasureTextFn = (text: string) => number;

export interface NiceTicksResult {
  step: number;
  decimals: number;
  ticks: Array<{ value: number; y: number; text: string }>;
}

export class PriceScale {
  #minDisplay = 0;
  #maxDisplay = 1;
  #maxVolume = 0;

  #plotY = 0;
  #plotH = 400;

  #percentMode = false;
  #anchorClose: number | null = null;
  #pricePrecision?: number;

  #axisWidth = MIN_AXIS_WIDTH_PX;
  #narrowSince: number | null = null;

  constructor(pricePrecision?: number) {
    this.#pricePrecision = pricePrecision;
  }

  get minDisplay(): number {
    return this.#minDisplay;
  }

  get maxDisplay(): number {
    return this.#maxDisplay;
  }

  get maxVolume(): number {
    return this.#maxVolume;
  }

  get axisWidth(): number {
    return this.#axisWidth;
  }

  get percentMode(): boolean {
    return this.#percentMode;
  }

  get anchorClose(): number | null {
    return this.#anchorClose;
  }

  setPlotBounds(plotY: number, plotH: number): void {
    this.#plotY = plotY;
    this.#plotH = Math.max(1, plotH);
  }

  setPrecision(precision?: number): void {
    this.#pricePrecision = precision;
  }

  setPercentAnchor(anchorClose: number | null): void {
    if (anchorClose !== null && Number.isFinite(anchorClose) && anchorClose > 0) {
      this.#percentMode = true;
      this.#anchorClose = anchorClose;
    } else {
      this.#percentMode = false;
      this.#anchorClose = null;
    }
  }

  toDisplayValue(price: number): number {
    if (this.#percentMode && this.#anchorClose !== null) {
      return (price / this.#anchorClose - 1) * 100;
    }
    return price;
  }

  fromDisplayValue(displayVal: number): number {
    if (this.#percentMode && this.#anchorClose !== null) {
      return (displayVal / 100 + 1) * this.#anchorClose;
    }
    return displayVal;
  }

  autoscale(minLow: number, maxHigh: number, maxVolume = 0): void {
    this.#maxVolume = Math.max(0, maxVolume);

    if (!Number.isFinite(minLow) || !Number.isFinite(maxHigh) || minLow > maxHigh) {
      this.#minDisplay = 0;
      this.#maxDisplay = 1;
      return;
    }

    const dMin = this.toDisplayValue(minLow);
    const dMax = this.toDisplayValue(maxHigh);
    const span = dMax - dMin;

    if (span <= 0) {
      const half = dMin === 0 ? 1 : Math.abs(dMin) * FLAT_PADDING_RATIO;
      this.#minDisplay = dMin - half;
      this.#maxDisplay = dMax + half;
    } else {
      const pad = span * AUTOSCALE_PADDING;
      this.#minDisplay = dMin - pad;
      this.#maxDisplay = dMax + pad;
    }
  }

  y(price: number): number {
    const d = this.toDisplayValue(price);
    const span = this.#maxDisplay - this.#minDisplay;
    if (span <= 0) return this.#plotY + this.#plotH / 2;
    const ratio = (d - this.#minDisplay) / span;
    return this.#plotY + this.#plotH - ratio * this.#plotH;
  }

  priceAtY(y: number): number {
    const ratio = (this.#plotY + this.#plotH - y) / this.#plotH;
    const d = this.#minDisplay + ratio * (this.#maxDisplay - this.#minDisplay);
    return this.fromDisplayValue(d);
  }

  volumeY(volume: number): number {
    const volBottom = this.#plotY + this.#plotH;
    if (this.#maxVolume <= 0 || volume <= 0) return volBottom;
    const volBandH = this.#plotH * 0.2;
    const ratio = Math.min(1, volume / this.#maxVolume);
    return volBottom - ratio * volBandH;
  }

  formatValue(price: number, decimals: number): string {
    const d = this.toDisplayValue(price);
    if (this.#percentMode) {
      const sign = d > 0 ? '+' : '';
      return `${sign}${d.toFixed(decimals)}%`;
    }
    return d.toFixed(decimals);
  }

  formatDisplayValue(displayVal: number, decimals: number): string {
    if (this.#percentMode) {
      const sign = displayVal > 0 ? '+' : '';
      return `${sign}${displayVal.toFixed(decimals)}%`;
    }
    return displayVal.toFixed(decimals);
  }

  computeNiceTicks(targetSpacingPx = TARGET_TICK_SPACING_PX): NiceTicksResult {
    const span = this.#maxDisplay - this.#minDisplay;
    if (!Number.isFinite(span) || span <= 0) {
      return { step: 1, decimals: this.#pricePrecision ?? 2, ticks: [] };
    }

    const desiredCount = Math.max(2, this.#plotH / targetSpacingPx);
    const rawStep = span / desiredCount;
    const exp = Math.floor(Math.log10(rawStep));
    const pow = Math.pow(10, exp);
    const frac = rawStep / pow;

    let bestFactor: number = NICE_FACTORS[0];
    let bestDiff = Infinity;
    for (let i = 0; i < NICE_FACTORS.length; i++) {
      const f = NICE_FACTORS[i];
      const diff = Math.abs(f - frac);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestFactor = f;
      }
    }

    const step = bestFactor * pow;
    const decimals = this.#deriveDecimals(step);

    const firstTick = Math.ceil(this.#minDisplay / step) * step;
    const ticks: Array<{ value: number; y: number; text: string }> = [];

    // Guard against floating-point drift with index loop
    const count = Math.floor((this.#maxDisplay - firstTick) / step) + 1;
    for (let i = 0; i < count && i < 200; i++) {
      const val = firstTick + i * step;
      if (val > this.#maxDisplay + step * 1e-9) break;
      const ratio = (val - this.#minDisplay) / span;
      const yPos = this.#plotY + this.#plotH - ratio * this.#plotH;
      if (yPos < this.#plotY - 1 || yPos > this.#plotY + this.#plotH + 1) continue;
      ticks.push({
        value: val,
        y: yPos,
        text: this.formatDisplayValue(val, decimals),
      });
    }

    return { step, decimals, ticks };
  }

  buildPriceLabels(targetSpacingPx = TARGET_TICK_SPACING_PX): {
    labels: PriceLabelView[];
    decimals: number;
  } {
    const { ticks, decimals } = this.computeNiceTicks(targetSpacingPx);
    return {
      labels: ticks.map((t) => ({ y: t.y, text: t.text })),
      decimals,
    };
  }

  /**
   * Label-width hysteresis:
   * - Grow immediately to max(current, measuredWidth).
   * - Shrink only if narrower by > 12px continuously for >= 2000ms.
   */
  updateAxisWidth(labels: string[], measureText: MeasureTextFn, now: number): number {
    let maxMeasured = 0;
    for (let i = 0; i < labels.length; i++) {
      const w = measureText(labels[i]);
      if (w > maxMeasured) maxMeasured = w;
    }

    const needed = Math.max(MIN_AXIS_WIDTH_PX, Math.ceil(maxMeasured + AXIS_LABEL_PADDING_PX));

    if (needed > this.#axisWidth) {
      this.#axisWidth = needed;
      this.#narrowSince = null;
    } else if (needed < this.#axisWidth - HYSTERESIS_SHRINK_THRESHOLD_PX) {
      if (this.#narrowSince === null) {
        this.#narrowSince = now;
      } else if (now - this.#narrowSince >= HYSTERESIS_SHRINK_DELAY_MS) {
        this.#axisWidth = needed;
        this.#narrowSince = null;
      }
    } else {
      this.#narrowSince = null;
    }

    return this.#axisWidth;
  }

  #deriveDecimals(step: number): number {
    if (this.#pricePrecision !== undefined && !this.#percentMode) {
      return this.#pricePrecision;
    }
    if (step >= 1) {
      // e.g. step = 2.5 needs 1 decimal
      const frac = step - Math.floor(step);
      return frac > 1e-9 ? 1 : 0;
    }
    const decimals = Math.ceil(-Math.log10(step) - 1e-9);
    // Account for 2.5 * 10^-k having one extra decimal digit
    const normalized = step * Math.pow(10, decimals);
    const hasHalf = Math.abs(normalized - Math.round(normalized)) > 1e-6;
    return Math.min(8, Math.max(0, decimals + (hasHalf ? 1 : 0)));
  }
}
