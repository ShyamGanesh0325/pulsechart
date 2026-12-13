// Columnar typed-array store for OHLCV bars and provenance flags.

import type { Bar } from './types';

const DEFAULT_INITIAL_CAPACITY = 64;
const DEFAULT_MAX_BARS = 50_000;

export class SeriesStore {
  #time: Float64Array;
  #open: Float64Array;
  #high: Float64Array;
  #low: Float64Array;
  #close: Float64Array;
  #volume: Float64Array;
  #firstTickT: Float64Array;
  #lastTickT: Float64Array;
  #version: Float64Array;
  #flags: Uint8Array;
  #lateCount: Uint16Array;

  #length = 0;
  #capacity: number;
  #maxBars: number;

  constructor(maxBars = DEFAULT_MAX_BARS, initialCapacity = DEFAULT_INITIAL_CAPACITY) {
    this.#maxBars = Math.max(1, maxBars);
    this.#capacity = Math.max(1, initialCapacity);
    this.#time = new Float64Array(this.#capacity);
    this.#open = new Float64Array(this.#capacity);
    this.#high = new Float64Array(this.#capacity);
    this.#low = new Float64Array(this.#capacity);
    this.#close = new Float64Array(this.#capacity);
    this.#volume = new Float64Array(this.#capacity);
    this.#firstTickT = new Float64Array(this.#capacity);
    this.#lastTickT = new Float64Array(this.#capacity);
    this.#version = new Float64Array(this.#capacity);
    this.#flags = new Uint8Array(this.#capacity);
    this.#lateCount = new Uint16Array(this.#capacity);
  }

  get length(): number {
    return this.#length;
  }

  get capacity(): number {
    return this.#capacity;
  }

  get maxBars(): number {
    return this.#maxBars;
  }

  timeAt(index: number): number {
    return this.#time[index];
  }

  openAt(index: number): number {
    return this.#open[index];
  }

  highAt(index: number): number {
    return this.#high[index];
  }

  lowAt(index: number): number {
    return this.#low[index];
  }

  closeAt(index: number): number {
    return this.#close[index];
  }

  volumeAt(index: number): number {
    return this.#volume[index];
  }

  firstTickTAt(index: number): number {
    return this.#firstTickT[index];
  }

  lastTickTAt(index: number): number {
    return this.#lastTickT[index];
  }

  flagsAt(index: number): number {
    return this.#flags[index];
  }

  versionAt(index: number): number {
    return this.#version[index];
  }

  lateCountAt(index: number): number {
    return this.#lateCount[index];
  }

  getBar(index: number): Bar {
    const v = this.#version[index];
    const bar: Bar = {
      time: this.#time[index],
      open: this.#open[index],
      high: this.#high[index],
      low: this.#low[index],
      close: this.#close[index],
      volume: this.#volume[index],
    };
    if (!Number.isNaN(v)) {
      bar.version = v;
    }
    return bar;
  }

  /** Binary search by timestamp; returns index >= 0 if found, or -(insertionPoint + 1). */
  indexOf(time: number): number {
    let lo = 0;
    let hi = this.#length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1;
      const midTime = this.#time[mid];
      if (midTime < time) {
        lo = mid + 1;
      } else if (midTime > time) {
        hi = mid - 1;
      } else {
        return mid;
      }
    }
    return -(lo + 1);
  }

  insertAt(
    index: number,
    time: number,
    open: number,
    high: number,
    low: number,
    close: number,
    volume: number,
    firstTickT: number,
    lastTickT: number,
    flags: number,
    version = Number.NaN,
    lateCount = 0,
  ): void {
    if (index < 0 || index > this.#length) {
      throw new RangeError(`insertAt index ${index} out of bounds [0, ${this.#length}]`);
    }
    if (this.#length === this.#capacity) {
      this.#grow();
    }
    if (index < this.#length) {
      const end = this.#length;
      this.#time.copyWithin(index + 1, index, end);
      this.#open.copyWithin(index + 1, index, end);
      this.#high.copyWithin(index + 1, index, end);
      this.#low.copyWithin(index + 1, index, end);
      this.#close.copyWithin(index + 1, index, end);
      this.#volume.copyWithin(index + 1, index, end);
      this.#firstTickT.copyWithin(index + 1, index, end);
      this.#lastTickT.copyWithin(index + 1, index, end);
      this.#version.copyWithin(index + 1, index, end);
      this.#flags.copyWithin(index + 1, index, end);
      this.#lateCount.copyWithin(index + 1, index, end);
    }
    this.#writeAt(
      index,
      time,
      open,
      high,
      low,
      close,
      volume,
      firstTickT,
      lastTickT,
      flags,
      version,
      lateCount,
    );
    this.#length++;
    this.#enforceRetention();
  }

  append(
    time: number,
    open: number,
    high: number,
    low: number,
    close: number,
    volume: number,
    firstTickT: number,
    lastTickT: number,
    flags: number,
    version = Number.NaN,
    lateCount = 0,
  ): void {
    this.insertAt(
      this.#length,
      time,
      open,
      high,
      low,
      close,
      volume,
      firstTickT,
      lastTickT,
      flags,
      version,
      lateCount,
    );
  }

  updateAt(
    index: number,
    open: number,
    high: number,
    low: number,
    close: number,
    volume: number,
    firstTickT: number,
    lastTickT: number,
    flags: number,
    version?: number,
    lateCount?: number,
  ): void {
    if (index < 0 || index >= this.#length) {
      throw new RangeError(`updateAt index ${index} out of bounds [0, ${this.#length})`);
    }
    this.#open[index] = open;
    this.#high[index] = high;
    this.#low[index] = low;
    this.#close[index] = close;
    this.#volume[index] = volume;
    this.#firstTickT[index] = firstTickT;
    this.#lastTickT[index] = lastTickT;
    this.#flags[index] = flags;
    if (version !== undefined) {
      this.#version[index] = version;
    }
    if (lateCount !== undefined) {
      this.#lateCount[index] = Math.min(65535, lateCount);
    }
  }

  /** Drop the first `count` oldest bars in one copyWithin per column. */
  dropOldest(count: number): void {
    if (count <= 0) return;
    if (count >= this.#length) {
      this.#length = 0;
      return;
    }
    const end = this.#length;
    this.#time.copyWithin(0, count, end);
    this.#open.copyWithin(0, count, end);
    this.#high.copyWithin(0, count, end);
    this.#low.copyWithin(0, count, end);
    this.#close.copyWithin(0, count, end);
    this.#volume.copyWithin(0, count, end);
    this.#firstTickT.copyWithin(0, count, end);
    this.#lastTickT.copyWithin(0, count, end);
    this.#version.copyWithin(0, count, end);
    this.#flags.copyWithin(0, count, end);
    this.#lateCount.copyWithin(0, count, end);
    this.#length -= count;
  }

  clear(): void {
    this.#length = 0;
  }

  #writeAt(
    index: number,
    time: number,
    open: number,
    high: number,
    low: number,
    close: number,
    volume: number,
    firstTickT: number,
    lastTickT: number,
    flags: number,
    version: number,
    lateCount: number,
  ): void {
    this.#time[index] = time;
    this.#open[index] = open;
    this.#high[index] = high;
    this.#low[index] = low;
    this.#close[index] = close;
    this.#volume[index] = volume;
    this.#firstTickT[index] = firstTickT;
    this.#lastTickT[index] = lastTickT;
    this.#flags[index] = flags;
    this.#version[index] = version;
    this.#lateCount[index] = Math.min(65535, lateCount);
  }

  #grow(): void {
    const nextCap = this.#capacity * 2;
    this.#time = growFloat64(this.#time, nextCap);
    this.#open = growFloat64(this.#open, nextCap);
    this.#high = growFloat64(this.#high, nextCap);
    this.#low = growFloat64(this.#low, nextCap);
    this.#close = growFloat64(this.#close, nextCap);
    this.#volume = growFloat64(this.#volume, nextCap);
    this.#firstTickT = growFloat64(this.#firstTickT, nextCap);
    this.#lastTickT = growFloat64(this.#lastTickT, nextCap);
    this.#version = growFloat64(this.#version, nextCap);
    this.#flags = growUint8(this.#flags, nextCap);
    this.#lateCount = growUint16(this.#lateCount, nextCap);
    this.#capacity = nextCap;
  }

  #enforceRetention(): void {
    if (this.#length <= this.#maxBars) return;
    const tenPercent = Math.max(1, Math.floor(this.#maxBars * 0.1));
    const excess = this.#length - this.#maxBars;
    const dropCount = Math.max(tenPercent, excess);
    this.dropOldest(dropCount);
  }
}

function growFloat64(src: Float64Array, nextCap: number): Float64Array {
  const dst = new Float64Array(nextCap);
  dst.set(src);
  return dst;
}

function growUint8(src: Uint8Array, nextCap: number): Uint8Array {
  const dst = new Uint8Array(nextCap);
  dst.set(src);
  return dst;
}

function growUint16(src: Uint16Array, nextCap: number): Uint16Array {
  const dst = new Uint16Array(nextCap);
  dst.set(src);
  return dst;
}
