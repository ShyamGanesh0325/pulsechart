// Canvas2D renderer: paints BaseScene and OverlayScene onto base and overlay canvases.

import type { BaseScene, OverlayScene, ThemeMode } from '../../core/scene';

export interface RangeEdgeTarget {
  id: number;
  leftHandleX: number;
  rightHandleX: number;
  plotY: number;
  plotH: number;
}

/** Hit-test range edge handles in CSS pixels with ±tolerance px (default 8px). */
export function hitTestRangeEdge(
  targets: readonly RangeEdgeTarget[],
  cssX: number,
  cssY: number,
  tolerance = 8,
): { id: number; edge: 'left' | 'right' } | null {
  for (let i = targets.length - 1; i >= 0; i--) {
    const t = targets[i];
    if (cssY < t.plotY || cssY > t.plotY + t.plotH) continue;
    const dLeft = Math.abs(cssX - t.leftHandleX);
    const dRight = Math.abs(cssX - t.rightHandleX);
    if (dLeft <= tolerance && dLeft <= dRight) {
      return { id: t.id, edge: 'left' };
    }
    if (dRight <= tolerance) {
      return { id: t.id, edge: 'right' };
    }
  }
  return null;
}
import { Provenance } from '../../core/types';

interface ThemePalette {
  bg: string;
  grid: string;
  axisBg: string;
  axisBorder: string;
  axisText: string;
  up: string;
  down: string;
  upVol: string;
  downVol: string;
  gapBg: string;
  gapHatch: string;
  gapText: string;
  bandBg: string;
  bandText: string;
  markerRevised: string;
  crosshair: string;
  crosshairLabelBg: string;
  crosshairLabelText: string;
  lastPriceBg: string;
  lastPriceStaleBg: string;
  lastPriceText: string;
  legendText: string;
  legendBg: string;
  rangeBg: string;
  rangeBorder: string;
}

const DARK_PALETTE: ThemePalette = {
  bg: '#0d1117',
  grid: 'rgba(255, 255, 255, 0.06)',
  axisBg: '#0d1117',
  axisBorder: 'rgba(255, 255, 255, 0.12)',
  axisText: '#9ca3af',
  up: '#26a69a',
  down: '#ef5350',
  upVol: 'rgba(38, 166, 154, 0.28)',
  downVol: 'rgba(239, 83, 80, 0.28)',
  gapBg: 'rgba(255, 255, 255, 0.02)',
  gapHatch: 'rgba(255, 255, 255, 0.09)',
  gapText: '#9ca3af',
  bandBg: 'rgba(59, 130, 246, 0.08)',
  bandText: '#93c5fd',
  markerRevised: '#f59e0b',
  crosshair: 'rgba(255, 255, 255, 0.35)',
  crosshairLabelBg: '#374151',
  crosshairLabelText: '#f9fafb',
  lastPriceBg: '#2563eb',
  lastPriceStaleBg: '#4b5563',
  lastPriceText: '#ffffff',
  legendText: '#e5e7eb',
  legendBg: 'rgba(13, 17, 23, 0.72)',
  rangeBg: 'rgba(59, 130, 246, 0.14)',
  rangeBorder: 'rgba(96, 165, 250, 0.7)',
};

const LIGHT_PALETTE: ThemePalette = {
  bg: '#ffffff',
  grid: 'rgba(0, 0, 0, 0.06)',
  axisBg: '#ffffff',
  axisBorder: 'rgba(0, 0, 0, 0.12)',
  axisText: '#4b5563',
  up: '#16a34a',
  down: '#dc2626',
  upVol: 'rgba(22, 163, 74, 0.24)',
  downVol: 'rgba(220, 38, 38, 0.24)',
  gapBg: 'rgba(0, 0, 0, 0.02)',
  gapHatch: 'rgba(0, 0, 0, 0.08)',
  gapText: '#6b7280',
  bandBg: 'rgba(37, 99, 235, 0.07)',
  bandText: '#1d4ed8',
  markerRevised: '#d97706',
  crosshair: 'rgba(0, 0, 0, 0.35)',
  crosshairLabelBg: '#1f2937',
  crosshairLabelText: '#ffffff',
  lastPriceBg: '#2563eb',
  lastPriceStaleBg: '#9ca3af',
  lastPriceText: '#ffffff',
  legendText: '#111827',
  legendBg: 'rgba(255, 255, 255, 0.82)',
  rangeBg: 'rgba(37, 99, 235, 0.12)',
  rangeBorder: 'rgba(37, 99, 235, 0.65)',
};

const FONT = '11px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace';

export class CanvasRenderer {
  #baseCanvas: HTMLCanvasElement;
  #overlayCanvas: HTMLCanvasElement;
  #baseCtx: CanvasRenderingContext2D;
  #overlayCtx: CanvasRenderingContext2D;
  #dpr = 1;
  #hatchPatterns = new Map<ThemeMode, CanvasPattern | null>();
  #rangeEdgeTargets: RangeEdgeTarget[] = [];

  constructor(baseCanvas: HTMLCanvasElement, overlayCanvas: HTMLCanvasElement) {
    this.#baseCanvas = baseCanvas;
    this.#overlayCanvas = overlayCanvas;
    const baseCtx = baseCanvas.getContext('2d');
    const overlayCtx = overlayCanvas.getContext('2d');
    if (!baseCtx || !overlayCtx) {
      throw new Error('Failed to acquire 2D canvas context');
    }
    this.#baseCtx = baseCtx;
    this.#overlayCtx = overlayCtx;
  }

  readonly measureText = (text: string): number => {
    this.#baseCtx.font = FONT;
    return this.#baseCtx.measureText(text).width;
  };

  getRangeEdgeTargets(): RangeEdgeTarget[] {
    return this.#rangeEdgeTargets;
  }

  setSize(cssWidth: number, cssHeight: number, dpr: number): void {
    this.#dpr = Math.max(1, dpr);
    const pxW = Math.max(0, Math.round(cssWidth * this.#dpr));
    const pxH = Math.max(0, Math.round(cssHeight * this.#dpr));

    if (this.#baseCanvas.width !== pxW || this.#baseCanvas.height !== pxH) {
      this.#baseCanvas.width = pxW;
      this.#baseCanvas.height = pxH;
    }
    if (this.#overlayCanvas.width !== pxW || this.#overlayCanvas.height !== pxH) {
      this.#overlayCanvas.width = pxW;
      this.#overlayCanvas.height = pxH;
    }
  }

  paintBase(scene: BaseScene): void {
    if (scene.width <= 0 || scene.height <= 0) return;
    const ctx = this.#baseCtx;
    const palette = scene.theme === 'light' ? LIGHT_PALETTE : DARK_PALETTE;
    const { plot } = scene;

    ctx.save();
    ctx.setTransform(this.#dpr, 0, 0, this.#dpr, 0, 0);
    ctx.font = FONT;

    // 1. Background
    ctx.fillStyle = palette.bg;
    ctx.fillRect(0, 0, scene.width, scene.height);

    // 2. Grid
    ctx.strokeStyle = palette.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 0; i < scene.grid.h.length; i++) {
      const y = snapHalf(scene.grid.h[i]);
      ctx.moveTo(plot.x, y);
      ctx.lineTo(plot.x + plot.w, y);
    }
    for (let i = 0; i < scene.grid.v.length; i++) {
      const x = snapHalf(scene.grid.v[i]);
      ctx.moveTo(x, plot.y);
      ctx.lineTo(x, plot.y + plot.h);
    }
    ctx.stroke();

    // Clip plot area for series content
    ctx.save();
    ctx.beginPath();
    ctx.rect(plot.x, plot.y, plot.w, plot.h);
    ctx.clip();

    // 3. Volume bars
    const volBottom = plot.y + plot.h;
    const candles = scene.candles;
    const volumes = scene.volumes;
    const hasCandles = candles.length > 0;
    for (let i = 0; i < volumes.length; i += 3) {
      const x = volumes[i];
      const w = Math.max(1, volumes[i + 1]);
      const yTop = volumes[i + 2];
      const h = volBottom - yTop;
      if (h <= 0) continue;

      let isUp = true;
      if (hasCandles) {
        const cIdx = (i / 3) * 7 + 6;
        if (cIdx < candles.length) {
          isUp = (candles[cIdx] & 1) === 1;
        }
      }
      ctx.fillStyle = isUp ? palette.upVol : palette.downVol;
      ctx.fillRect(x - w * 0.5, yTop, w, h);
    }

    // 4. Gap hatches (diagonal pattern created once and cached)
    if (scene.gaps.length > 0) {
      const pattern = this.#getHatchPattern(ctx, scene.theme, palette);
      for (let i = 0; i < scene.gaps.length; i++) {
        const g = scene.gaps[i];
        const x0 = Math.max(plot.x, g.x0);
        const x1 = Math.min(plot.x + plot.w, g.x1);
        const gw = x1 - x0;
        if (gw <= 0) continue;

        ctx.fillStyle = palette.gapBg;
        ctx.fillRect(x0, plot.y, gw, plot.h);
        if (pattern) {
          ctx.fillStyle = pattern;
          ctx.fillRect(x0, plot.y, gw, plot.h);
        }
        if (gw >= 40) {
          ctx.fillStyle = palette.gapText;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(g.label, x0 + gw * 0.5, plot.y + plot.h * 0.5);
        }
      }
    }

    // 5. Reconnect bands
    if (scene.bands.length > 0) {
      for (let i = 0; i < scene.bands.length; i++) {
        const b = scene.bands[i];
        const x0 = Math.max(plot.x, b.x0);
        const x1 = Math.min(plot.x + plot.w, b.x1);
        const bw = x1 - x0;
        if (bw <= 0) continue;
        ctx.save();
        if (b.faded) ctx.globalAlpha = 0.45;
        ctx.fillStyle = palette.bandBg;
        ctx.fillRect(x0, plot.y, bw, plot.h);
        if (bw > 90) {
          ctx.fillStyle = palette.bandText;
          ctx.textAlign = 'left';
          ctx.textBaseline = 'top';
          ctx.fillText(b.label, x0 + 6, plot.y + 6);
        }
        ctx.restore();
      }
    }

    // 6. Candles (wick then body; 1px body when tiny)
    if (candles.length > 0) {
      // Up wicks
      ctx.strokeStyle = palette.up;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let i = 0; i < candles.length; i += 7) {
        if ((candles[i + 6] & 1) !== 1) continue;
        const x = snapHalf(candles[i]);
        ctx.moveTo(x, candles[i + 4]);
        ctx.lineTo(x, candles[i + 5]);
      }
      ctx.stroke();

      // Down wicks
      ctx.strokeStyle = palette.down;
      ctx.beginPath();
      for (let i = 0; i < candles.length; i += 7) {
        if ((candles[i + 6] & 1) !== 0) continue;
        const x = snapHalf(candles[i]);
        ctx.moveTo(x, candles[i + 4]);
        ctx.lineTo(x, candles[i + 5]);
      }
      ctx.stroke();

      // Up bodies
      ctx.fillStyle = palette.up;
      for (let i = 0; i < candles.length; i += 7) {
        if ((candles[i + 6] & 1) !== 1) continue;
        const x = candles[i];
        const wBody = candles[i + 1];
        const yOpen = candles[i + 2];
        const yClose = candles[i + 3];
        const top = Math.min(yOpen, yClose);
        const h = Math.max(1, Math.abs(yClose - yOpen));
        ctx.fillRect(x - wBody * 0.5, top, wBody, h);
      }

      // Down bodies
      ctx.fillStyle = palette.down;
      for (let i = 0; i < candles.length; i += 7) {
        if ((candles[i + 6] & 1) !== 0) continue;
        const x = candles[i];
        const wBody = candles[i + 1];
        const yOpen = candles[i + 2];
        const yClose = candles[i + 3];
        const top = Math.min(yOpen, yClose);
        const h = Math.max(1, Math.abs(yClose - yOpen));
        ctx.fillRect(x - wBody * 0.5, top, wBody, h);
      }

      // BACKFILLED dashed body outlines
      if (scene.showDataQuality) {
        ctx.save();
        ctx.strokeStyle = palette.bandText;
        ctx.lineWidth = 1;
        ctx.setLineDash([2, 2]);
        for (let i = 0; i < candles.length; i += 7) {
          const flags = candles[i + 6] >> 1;
          if ((flags & Provenance.BACKFILLED) === 0) continue;
          const x = candles[i];
          const wBody = candles[i + 1];
          const yOpen = candles[i + 2];
          const yClose = candles[i + 3];
          const top = Math.min(yOpen, yClose);
          const h = Math.max(1, Math.abs(yClose - yOpen));
          ctx.strokeRect(snapHalf(x - wBody * 0.5), snapHalf(top), wBody, h);
        }
        ctx.restore();
      }
    }

    // 7. LOD lines (when spacing < 2)
    if (scene.lodLines && scene.lodLines.length > 0) {
      const lod = scene.lodLines;
      ctx.strokeStyle = palette.up;
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let i = 0; i < lod.length; i += 3) {
        const x = snapHalf(lod[i]);
        ctx.moveTo(x, lod[i + 1]);
        ctx.lineTo(x, lod[i + 2]);
      }
      ctx.stroke();
    }

    // 8. Revised/backfilled markers
    if (scene.markers.length > 0) {
      ctx.fillStyle = palette.markerRevised;
      for (let i = 0; i < scene.markers.length; i++) {
        const m = scene.markers[i];
        ctx.beginPath();
        ctx.arc(m.x, m.y, 2.5, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Last-price horizontal line (inside plot)
    if (scene.lastPrice) {
      const lp = scene.lastPrice;
      const y = snapHalf(lp.y);
      const lpColor = lp.stale ? palette.lastPriceStaleBg : lp.isUp ? palette.up : palette.down;
      ctx.save();
      ctx.strokeStyle = lpColor;
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      ctx.moveTo(plot.x, y);
      ctx.lineTo(plot.x + plot.w, y);
      ctx.stroke();
      ctx.restore();
    }

    ctx.restore(); // end plot clip

    // 9. Price axis
    const axisX = plot.x + plot.w;
    const axisW = scene.width - axisX;
    ctx.fillStyle = palette.axisBg;
    ctx.fillRect(axisX, 0, axisW, scene.height);

    ctx.strokeStyle = palette.axisBorder;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(snapHalf(axisX), plot.y);
    ctx.lineTo(snapHalf(axisX), plot.y + plot.h);
    ctx.moveTo(plot.x, snapHalf(plot.y + plot.h));
    ctx.lineTo(axisX, snapHalf(plot.y + plot.h));
    ctx.stroke();

    const pillH = 28;
    const pillY = scene.lastPrice
      ? clamp(scene.lastPrice.y - pillH * 0.5, plot.y, plot.y + plot.h - pillH)
      : -1;

    ctx.fillStyle = palette.axisText;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    for (let i = 0; i < scene.priceLabels.length; i++) {
      const pl = scene.priceLabels[i];
      if (scene.lastPrice && pl.y + 7 >= pillY && pl.y - 7 <= pillY + pillH) {
        continue;
      }
      ctx.fillText(pl.text, axisX + 6, pl.y);
    }

    // 10. Time axis
    const timeY = plot.y + plot.h;
    ctx.fillStyle = palette.axisText;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (let i = 0; i < scene.timeLabels.length; i++) {
      const tl = scene.timeLabels[i];
      ctx.fillText(tl.text, tl.x, timeY + 6);
    }

    // 11. Last-price pill + countdown on price axis
    if (scene.lastPrice) {
      const lp = scene.lastPrice;
      const lpColor = lp.stale ? palette.lastPriceStaleBg : lp.isUp ? palette.up : palette.down;
      ctx.fillStyle = lpColor;
      ctx.fillRect(axisX + 1, pillY, Math.max(0, axisW - 2), pillH);

      ctx.fillStyle = palette.lastPriceText;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(lp.text, axisX + 6, pillY + 3);
      ctx.fillText(lp.stale ? 'STALE' : lp.countdown, axisX + 6, pillY + 15);
    }

    // 12. Compact feed-health pill (top-right inside plot)
    if (scene.feedHealth) {
      const fh = scene.feedHealth;
      const pillW = ctx.measureText(fh.label).width + 16;
      const px = plot.x + plot.w - pillW - 8;
      const py = plot.y + 8;
      ctx.fillStyle = palette.legendBg;
      ctx.fillRect(px, py, pillW, 20);
      ctx.strokeStyle =
        fh.status === 'live'
          ? palette.up
          : fh.status === 'stale'
            ? palette.markerRevised
            : palette.down;
      ctx.lineWidth = 1;
      ctx.strokeRect(snapHalf(px), snapHalf(py), pillW, 20);
      ctx.fillStyle =
        fh.status === 'live'
          ? palette.up
          : fh.status === 'stale'
            ? palette.markerRevised
            : palette.down;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(fh.label, px + pillW * 0.5, py + 10);
    }

    ctx.restore();
  }

  paintOverlay(scene: OverlayScene): void {
    if (scene.width <= 0 || scene.height <= 0) return;
    const ctx = this.#overlayCtx;
    const palette = scene.theme === 'light' ? LIGHT_PALETTE : DARK_PALETTE;
    const { plot } = scene;

    ctx.save();
    ctx.setTransform(this.#dpr, 0, 0, this.#dpr, 0, 0);
    ctx.clearRect(0, 0, scene.width, scene.height);
    ctx.font = FONT;

    // 1. Ranges (translucent band + visible 8x28 high-contrast grip handles in CSS px)
    this.#rangeEdgeTargets = [];
    if (scene.ranges.length > 0) {
      for (let i = 0; i < scene.ranges.length; i++) {
        const r = scene.ranges[i];
        const rawX0 = Math.min(r.x0, r.x1);
        const rawX1 = Math.max(r.x0, r.x1);
        const x0 = Math.max(plot.x, rawX0);
        const x1 = Math.min(plot.x + plot.w, rawX1);
        const rw = x1 - x0;
        if (rw > 0) {
          ctx.fillStyle = palette.rangeBg;
          ctx.fillRect(x0, plot.y, rw, plot.h);
          ctx.strokeStyle = palette.rangeBorder;
          ctx.lineWidth = 1;
          ctx.strokeRect(snapHalf(x0), snapHalf(plot.y), rw, plot.h);
        }

        const leftVisible = rawX0 >= plot.x && rawX0 <= plot.x + plot.w;
        const rightVisible = rawX1 >= plot.x && rawX1 <= plot.x + plot.w;
        const cy = plot.y + plot.h * 0.5;

        if (leftVisible) {
          this.#drawGripPill(ctx, rawX0, cy, palette);
        }
        if (rightVisible) {
          this.#drawGripPill(ctx, rawX1, cy, palette);
        }

        this.#rangeEdgeTargets.push({
          id: r.id,
          leftHandleX: leftVisible ? rawX0 : Number.NaN,
          rightHandleX: rightVisible ? rawX1 : Number.NaN,
          plotY: plot.y,
          plotH: plot.h,
        });
      }
    }

    // 2. Crosshair lines + axis pills
    if (scene.crosshair) {
      const ch = scene.crosshair;
      const cx = snapHalf(ch.x);
      const cy = snapHalf(ch.y);

      ctx.save();
      ctx.strokeStyle = palette.crosshair;
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      if (cx >= plot.x && cx <= plot.x + plot.w) {
        ctx.moveTo(cx, plot.y);
        ctx.lineTo(cx, plot.y + plot.h);
      }
      if (cy >= plot.y && cy <= plot.y + plot.h) {
        ctx.moveTo(plot.x, cy);
        ctx.lineTo(plot.x + plot.w, cy);
      }
      ctx.stroke();
      ctx.restore();

      // Price pill on right axis (tall opaque pill masks any regular label underneath)
      const axisX = plot.x + plot.w;
      const axisW = scene.width - axisX;
      ctx.fillStyle = palette.crosshairLabelBg;
      ctx.fillRect(axisX + 1, cy - 10, Math.max(0, axisW - 2), 20);
      ctx.fillStyle = palette.crosshairLabelText;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(ch.priceText, axisX + 6, cy);

      // Time pill on bottom axis
      const tw = ctx.measureText(ch.timeText).width + 12;
      const tx = clamp(cx - tw * 0.5, plot.x, axisX - tw);
      ctx.fillStyle = palette.crosshairLabelBg;
      ctx.fillRect(tx, plot.y + plot.h + 2, tw, 18);
      ctx.fillStyle = palette.crosshairLabelText;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(ch.timeText, tx + tw * 0.5, plot.y + plot.h + 11);
    }

    // 3. OHLCV legend top-left
    if (scene.legend) {
      const lg = scene.legend;
      const prov = lg.provenanceText ? `  (${lg.provenanceText})` : '';
      const text = `${lg.symbol} · ${lg.timeframe}  O ${lg.open}  H ${lg.high}  L ${lg.low}  C ${lg.close}  V ${lg.volume}${prov}`;
      const w = ctx.measureText(text).width + 14;
      ctx.fillStyle = palette.legendBg;
      ctx.fillRect(plot.x + 6, plot.y + 6, Math.min(w, plot.w - 12), 20);
      ctx.fillStyle = palette.legendText;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, plot.x + 12, plot.y + 16, Math.max(10, plot.w - 24));
    }

    ctx.restore();
  }

  #getHatchPattern(
    ctx: CanvasRenderingContext2D,
    theme: ThemeMode,
    palette: ThemePalette,
  ): CanvasPattern | null {
    if (this.#hatchPatterns.has(theme)) {
      return this.#hatchPatterns.get(theme) ?? null;
    }
    const tile = document.createElement('canvas');
    tile.width = 8;
    tile.height = 8;
    const tctx = tile.getContext('2d');
    let pattern: CanvasPattern | null = null;
    if (tctx) {
      tctx.strokeStyle = palette.gapHatch;
      tctx.lineWidth = 1;
      tctx.beginPath();
      tctx.moveTo(0, 8);
      tctx.lineTo(8, 0);
      tctx.stroke();
      pattern = ctx.createPattern(tile, 'repeat');
    }
    this.#hatchPatterns.set(theme, pattern);
    return pattern;
  }

  #drawGripPill(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    palette: ThemePalette,
  ): void {
    const w = 8;
    const h = 28;
    const x = Math.round(cx - w * 0.5);
    const y = Math.round(cy - h * 0.5);
    ctx.fillStyle = palette.lastPriceBg;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 1;
    ctx.beginPath();
    if (typeof ctx.roundRect === 'function') {
      ctx.roundRect(x, y, w, h, 4);
    } else {
      ctx.rect(x, y, w, h);
    }
    ctx.fill();
    ctx.stroke();

    // 2 short high-contrast vertical grip lines inside pill
    ctx.strokeStyle = '#ffffff';
    ctx.beginPath();
    ctx.moveTo(snapHalf(cx - 1.5), cy - 6);
    ctx.lineTo(snapHalf(cx - 1.5), cy + 6);
    ctx.moveTo(snapHalf(cx + 1.5), cy - 6);
    ctx.lineTo(snapHalf(cx + 1.5), cy + 6);
    ctx.stroke();
  }
}

function snapHalf(v: number): number {
  return Math.round(v) + 0.5;
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}
