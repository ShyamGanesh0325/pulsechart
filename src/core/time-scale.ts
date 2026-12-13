// Time scale: logical index to pixel mapping, pan/zoom/follow-live, and timeframe anchor.

const MIN_SPACING = 1;
const MAX_SPACING = 60;
const DEFAULT_SPACING = 10;
const DEFAULT_RIGHT_MARGIN_BARS = 5;

export interface LogicalRange {
  fromL: number;
  toL: number;
}

export class TimeScale {
  #tfMs: number;
  #rightL = 0;
  #spacing = DEFAULT_SPACING;
  #rightMarginBars = DEFAULT_RIGHT_MARGIN_BARS;
  #plotLeft = 0;
  #plotW = 800;
  #followLive = true;
  #newSinceDetached = 0;

  constructor(tfMs = 60_000, rightMarginBars = DEFAULT_RIGHT_MARGIN_BARS) {
    this.#tfMs = tfMs;
    this.#rightMarginBars = rightMarginBars;
  }

  get tfMs(): number {
    return this.#tfMs;
  }

  get rightL(): number {
    return this.#rightL;
  }

  get spacing(): number {
    return this.#spacing;
  }

  get rightMarginBars(): number {
    return this.#rightMarginBars;
  }

  get plotLeft(): number {
    return this.#plotLeft;
  }

  get plotRight(): number {
    return this.#plotLeft + this.#plotW;
  }

  get plotW(): number {
    return this.#plotW;
  }

  get followLive(): boolean {
    return this.#followLive;
  }

  get newSinceDetached(): number {
    return this.#newSinceDetached;
  }

  timeToL(t: number): number {
    return t / this.#tfMs;
  }

  lToTime(l: number): number {
    return l * this.#tfMs;
  }

  x(l: number): number {
    return this.plotRight - (this.#rightL - l) * this.#spacing;
  }

  L(x: number): number {
    return this.#rightL - (this.plotRight - x) / this.#spacing;
  }

  setPlotBounds(plotLeft: number, plotW: number): void {
    this.#plotLeft = plotLeft;
    this.#plotW = Math.max(1, plotW);
  }

  /** Resize keeping the right-edge time fixed. */
  resize(newPlotLeft: number, newPlotW: number): void {
    this.#plotLeft = newPlotLeft;
    this.#plotW = Math.max(1, newPlotW);
  }

  zoomAt(anchorX: number, factor: number, firstL?: number, lastL?: number): void {
    if (!Number.isFinite(factor) || factor <= 0) return;
    const anchorL = this.L(anchorX);
    const nextSpacing = clamp(this.#spacing * factor, MIN_SPACING, MAX_SPACING);
    this.#spacing = nextSpacing;
    this.#rightL = anchorL + (this.plotRight - anchorX) / this.#spacing;
    this.#clampToSeries(firstL, lastL);
    this.#updateFollowLive(lastL);
  }

  pan(dx: number, firstL?: number, lastL?: number): void {
    if (!Number.isFinite(dx)) return;
    this.#rightL -= dx / this.#spacing;
    this.#clampToSeries(firstL, lastL);
    this.#updateFollowLive(lastL);
  }

  /** Append notification: shift rightL by 1 ONLY when following live; otherwise increment newSinceDetached. */
  onBarAppended(lastL?: number): void {
    if (this.#followLive) {
      this.#rightL += 1;
      if (lastL !== undefined && this.#rightL < lastL + this.#rightMarginBars - 0.5) {
        this.#rightL = lastL + this.#rightMarginBars;
      }
    } else {
      this.#newSinceDetached += 1;
    }
  }

  scrollToLive(lastL: number): void {
    this.#rightL = lastL + this.#rightMarginBars;
    this.#followLive = true;
    this.#newSinceDetached = 0;
  }

  fitAll(firstL: number, lastL: number): void {
    if (!Number.isFinite(firstL) || !Number.isFinite(lastL) || lastL < firstL) return;
    const span = Math.max(1, lastL - firstL + 1 + this.#rightMarginBars);
    this.#spacing = clamp(this.#plotW / span, MIN_SPACING, MAX_SPACING);
    this.#rightL = lastL + this.#rightMarginBars;
    this.#followLive = true;
    this.#newSinceDetached = 0;
  }

  /** Switch timeframe keeping the time at plot centre fixed (or expanding sparse data to ~80% of plot). */
  switchTimeframe(newTfMs: number, lastTime?: number, firstTime?: number): void {
    const centerX = this.#plotLeft + this.#plotW / 2;
    const centerTime = this.L(centerX) * this.#tfMs;
    this.#tfMs = newTfMs;

    if (this.#followLive && lastTime !== undefined) {
      const newLastL = lastTime / newTfMs;
      this.#rightL = newLastL + this.#rightMarginBars;
      this.#newSinceDetached = 0;
    } else {
      const newCenterL = centerTime / newTfMs;
      this.#rightL = newCenterL + (this.plotRight - centerX) / this.#spacing;
    }

    if (firstTime !== undefined && lastTime !== undefined && lastTime >= firstTime) {
      const dataBars = (lastTime - firstTime) / newTfMs + 1;
      if (dataBars * this.#spacing < this.#plotW * 0.4) {
        this.#spacing = clamp((this.#plotW * 0.8) / dataBars, MIN_SPACING, MAX_SPACING);
        this.#rightL = lastTime / newTfMs + this.#rightMarginBars;
        this.#followLive = true;
        this.#newSinceDetached = 0;
      }
    }
  }

  visibleLogicalRange(): LogicalRange {
    const fromL = Math.floor(this.L(this.#plotLeft)) - 1;
    const toL = Math.ceil(this.#rightL) + 1;
    return { fromL, toL };
  }

  #clampToSeries(firstL?: number, lastL?: number): void {
    if (firstL === undefined || lastL === undefined || lastL < firstL) return;
    const barsOnScreen = this.#plotW / this.#spacing;
    const halfScreenBars = barsOnScreen * 0.5;
    const minRightL = firstL + halfScreenBars;
    const maxRightL = lastL + halfScreenBars;
    if (this.#rightL < minRightL) {
      this.#rightL = minRightL;
    } else if (this.#rightL > maxRightL) {
      this.#rightL = maxRightL;
    }
  }

  #updateFollowLive(lastL?: number): void {
    if (lastL === undefined) return;
    if (this.#rightL >= lastL + this.#rightMarginBars - 0.5) {
      this.#followLive = true;
      this.#newSinceDetached = 0;
    } else {
      this.#followLive = false;
    }
  }
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}
