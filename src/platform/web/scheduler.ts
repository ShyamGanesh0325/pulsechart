// Dirty-flag requestAnimationFrame scheduler for base and overlay render passes.

export type RenderLayer = 'base' | 'overlay';

export interface FrameCounts {
  base: number;
  overlay: number;
}

export class RenderScheduler {
  #baseDirty = false;
  #overlayDirty = false;
  #rafId: number | null = null;
  #destroyed = false;

  #baseFrames = 0;
  #overlayFrames = 0;

  #onFlush: (baseDirty: boolean, overlayDirty: boolean) => void;
  #onRafCount?: (delta: number) => void;

  constructor(
    onFlush: (baseDirty: boolean, overlayDirty: boolean) => void,
    onRafCount?: (delta: number) => void,
  ) {
    this.#onFlush = onFlush;
    this.#onRafCount = onRafCount;
  }

  invalidate(layer: RenderLayer): void {
    if (this.#destroyed) return;
    if (layer === 'base') {
      this.#baseDirty = true;
    } else {
      this.#overlayDirty = true;
    }
    if (this.#rafId === null) {
      this.#onRafCount?.(1);
      this.#rafId = requestAnimationFrame(this.#flush);
    }
  }

  getFrameCounts(): FrameCounts {
    return { base: this.#baseFrames, overlay: this.#overlayFrames };
  }

  cancel(): void {
    this.#destroyed = true;
    this.#baseDirty = false;
    this.#overlayDirty = false;
    if (this.#rafId !== null) {
      cancelAnimationFrame(this.#rafId);
      this.#rafId = null;
      this.#onRafCount?.(-1);
    }
  }

  #flush = (): void => {
    this.#rafId = null;
    this.#onRafCount?.(-1);
    if (this.#destroyed) return;

    const doBase = this.#baseDirty;
    const doOverlay = this.#overlayDirty;
    this.#baseDirty = false;
    this.#overlayDirty = false;

    if (doBase) this.#baseFrames++;
    if (doOverlay) this.#overlayFrames++;

    if (doBase || doOverlay) {
      this.#onFlush(doBase, doOverlay);
    }
  };
}
