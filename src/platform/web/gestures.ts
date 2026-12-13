// Unified Pointer Events, wheel, and keyboard input handler (pan, pinch, long-press, shift-drag).

import type { ChartModel } from '../../core/chart-model';
import type { RangeHitTarget } from '../../render/canvas/canvas-renderer';
import type { RenderLayer } from './scheduler';

export interface GestureHooks {
  addListener: <T extends EventTarget>(
    target: T,
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: AddEventListenerOptions | boolean,
  ) => void;
  setTimeout: (cb: () => void, ms: number) => () => void;
  getRangeHitTargets?: () => RangeHitTarget[];
}

interface PointerState {
  id: number;
  x: number;
  y: number;
  type: string;
}

const LONG_PRESS_MS = 450;
const LONG_PRESS_MAX_MOVE_PX = 6;
const DOUBLE_TAP_MS = 300;
const DOUBLE_TAP_MAX_DIST_PX = 24;

export function attachGestures(
  wrapper: HTMLElement,
  overlayCanvas: HTMLCanvasElement,
  model: ChartModel,
  invalidate: (layer: RenderLayer) => void,
  hooks: GestureHooks,
): () => void {
  const pointers = new Map<number, PointerState>();

  let mode: 'idle' | 'pan' | 'range' | 'rangeEdge' | 'crosshair' | 'pinch' = 'idle';
  let dragStartX = 0;
  let lastX = 0;
  let editingRangeId = 0;
  let editingEdge: 'left' | 'right' = 'left';
  let prevPinchDist = 0;
  let prevPinchCentroidX = 0;

  let cancelLongPress: (() => void) | null = null;
  let lastTapTime = 0;
  let lastTapX = 0;
  let lastTapY = 0;

  const clearLongPress = () => {
    if (cancelLongPress) {
      cancelLongPress();
      cancelLongPress = null;
    }
  };

  const toLocal = (e: PointerEvent | WheelEvent | MouseEvent) => {
    const rect = overlayCanvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  };

  const onPointerDown = (raw: Event) => {
    const e = raw as PointerEvent;
    if (e.button !== 0 && e.pointerType === 'mouse') return;

    wrapper.focus({ preventScroll: true });
    const { x, y } = toLocal(e);

    try {
      overlayCanvas.setPointerCapture(e.pointerId);
    } catch {
      // Ignore if pointer capture is unavailable
    }

    pointers.set(e.pointerId, { id: e.pointerId, x, y, type: e.pointerType });

    if (pointers.size === 2) {
      clearLongPress();
      mode = 'pinch';
      const [p1, p2] = Array.from(pointers.values());
      prevPinchDist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
      prevPinchCentroidX = (p1.x + p2.x) * 0.5;
      return;
    }

    if (pointers.size === 1) {
      dragStartX = x;
      lastX = x;

      // Hit-test range cards (pin / close) and edge handles
      const targets = hooks.getRangeHitTargets?.() ?? [];
      for (let i = targets.length - 1; i >= 0; i--) {
        const t = targets[i];
        if (inRect(x, y, t.pinRect)) {
          model.pinRange(t.id);
          invalidate('overlay');
          return;
        }
        if (inRect(x, y, t.closeRect)) {
          model.removeRange(t.id);
          invalidate('overlay');
          return;
        }
        if (y >= t.plotY && y <= t.plotY + t.plotH) {
          if (Math.abs(x - t.leftHandleX) <= 6) {
            mode = 'rangeEdge';
            editingRangeId = t.id;
            editingEdge = 'left';
            return;
          }
          if (Math.abs(x - t.rightHandleX) <= 6) {
            mode = 'rangeEdge';
            editingRangeId = t.id;
            editingEdge = 'right';
            return;
          }
        }
      }

      if (e.pointerType === 'touch') {
        // Double-tap detection
        const now = performance.now();
        if (
          now - lastTapTime < DOUBLE_TAP_MS &&
          Math.hypot(x - lastTapX, y - lastTapY) < DOUBLE_TAP_MAX_DIST_PX
        ) {
          lastTapTime = 0;
          clearLongPress();
          model.fitAll();
          invalidate('base');
          invalidate('overlay');
          return;
        }
        lastTapTime = now;
        lastTapX = x;
        lastTapY = y;

        mode = 'pan';
        clearLongPress();
        cancelLongPress = hooks.setTimeout(() => {
          cancelLongPress = null;
          if (pointers.size === 1 && mode === 'pan') {
            mode = 'crosshair';
            model.setCrosshair(x, y);
            invalidate('overlay');
          }
        }, LONG_PRESS_MS);
      } else if (e.shiftKey) {
        mode = 'range';
        model.setRangeByPixels(x, x, false);
        invalidate('overlay');
      } else {
        mode = 'pan';
      }
    }
  };

  const onPointerMove = (raw: Event) => {
    const e = raw as PointerEvent;
    const { x, y } = toLocal(e);

    const existing = pointers.get(e.pointerId);
    if (existing) {
      existing.x = x;
      existing.y = y;
    }

    if (pointers.size === 2 && mode === 'pinch') {
      const [p1, p2] = Array.from(pointers.values());
      const dist = Math.hypot(p2.x - p1.x, p2.y - p1.y);
      const centroidX = (p1.x + p2.x) * 0.5;
      if (prevPinchDist > 0 && dist > 0) {
        model.zoomAt(centroidX, dist / prevPinchDist);
      }
      const dx = centroidX - prevPinchCentroidX;
      if (dx !== 0) {
        model.pan(dx);
      }
      prevPinchDist = dist;
      prevPinchCentroidX = centroidX;
      invalidate('base');
      invalidate('overlay');
      return;
    }

    if (pointers.size === 1 && existing) {
      if (existing.type === 'touch' && cancelLongPress) {
        if (Math.hypot(x - dragStartX, y - lastTapY) > LONG_PRESS_MAX_MOVE_PX) {
          clearLongPress();
        }
      }

      if (mode === 'crosshair') {
        if (Math.abs(x - dragStartX) > LONG_PRESS_MAX_MOVE_PX) {
          mode = 'range';
          model.setRangeByPixels(dragStartX, x, false);
        } else {
          model.setCrosshair(x, y);
        }
        invalidate('overlay');
        return;
      }

      if (mode === 'range') {
        model.setRangeByPixels(dragStartX, x, false);
        invalidate('overlay');
        return;
      }

      if (mode === 'rangeEdge') {
        model.updateRangeEdgeByPixels(editingRangeId, editingEdge, x, false);
        invalidate('overlay');
        return;
      }

      if (mode === 'pan') {
        const dx = x - lastX;
        lastX = x;
        if (dx !== 0) {
          model.pan(dx);
          invalidate('base');
          invalidate('overlay');
        }
        return;
      }
    }

    // Hover: ONLY invalidate overlay, NEVER base!
    if (pointers.size === 0) {
      model.setCrosshair(x, y);
      invalidate('overlay');
    }
  };

  const endPointer = (raw: Event) => {
    const e = raw as PointerEvent;
    clearLongPress();
    pointers.delete(e.pointerId);

    try {
      if (overlayCanvas.hasPointerCapture(e.pointerId)) {
        overlayCanvas.releasePointerCapture(e.pointerId);
      }
    } catch {
      // Ignore
    }

    if (pointers.size < 2 && mode === 'pinch') {
      mode = 'idle';
    }
    if (pointers.size === 0) {
      if (mode === 'range') {
        const { x } = toLocal(e);
        model.setRangeByPixels(dragStartX, x, true);
        invalidate('overlay');
      } else if (mode === 'rangeEdge') {
        const { x } = toLocal(e);
        model.updateRangeEdgeByPixels(editingRangeId, editingEdge, x, true);
        invalidate('overlay');
      }
      mode = 'idle';
    }
  };

  const onPointerLeave = () => {
    if (pointers.size === 0) {
      model.clearCrosshair();
      invalidate('overlay');
    }
  };

  const onDoubleClick = () => {
    model.fitAll();
    invalidate('base');
    invalidate('overlay');
  };

  const onWheel = (raw: Event) => {
    const e = raw as WheelEvent;
    e.preventDefault();
    const { x } = toLocal(e);

    if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
      const dx = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      model.pan(-dx);
    } else if (e.deltaY !== 0) {
      const factor = Math.exp(-e.deltaY * 0.0015);
      model.zoomAt(x, factor);
    }
    invalidate('base');
    invalidate('overlay');
  };

  const onKeyDown = (raw: Event) => {
    const e = raw as KeyboardEvent;
    switch (e.key) {
      case 'ArrowLeft':
        e.preventDefault();
        model.pan(60);
        invalidate('base');
        invalidate('overlay');
        break;
      case 'ArrowRight':
        e.preventDefault();
        model.pan(-60);
        invalidate('base');
        invalidate('overlay');
        break;
      case '+':
      case '=': {
        e.preventDefault();
        const rect = overlayCanvas.getBoundingClientRect();
        model.zoomAt(rect.width * 0.5, 1.25);
        invalidate('base');
        invalidate('overlay');
        break;
      }
      case '-':
      case '_': {
        e.preventDefault();
        const rect = overlayCanvas.getBoundingClientRect();
        model.zoomAt(rect.width * 0.5, 0.8);
        invalidate('base');
        invalidate('overlay');
        break;
      }
      case 'Home':
        e.preventDefault();
        model.fitAll();
        invalidate('base');
        invalidate('overlay');
        break;
      case 'End':
        e.preventDefault();
        model.scrollToLive();
        invalidate('base');
        invalidate('overlay');
        break;
      case 'Escape':
        e.preventDefault();
        model.clearRanges();
        model.clearCrosshair();
        invalidate('overlay');
        break;
    }
  };

  const preventDefault = (e: Event) => {
    e.preventDefault();
  };

  hooks.addListener(overlayCanvas, 'pointerdown', onPointerDown);
  hooks.addListener(overlayCanvas, 'pointermove', onPointerMove);
  hooks.addListener(overlayCanvas, 'pointerup', endPointer);
  hooks.addListener(overlayCanvas, 'pointercancel', endPointer);
  hooks.addListener(overlayCanvas, 'pointerleave', onPointerLeave);
  hooks.addListener(overlayCanvas, 'dblclick', onDoubleClick);
  hooks.addListener(overlayCanvas, 'wheel', onWheel, { passive: false });
  hooks.addListener(overlayCanvas, 'contextmenu', preventDefault);
  hooks.addListener(wrapper, 'keydown', onKeyDown);
  hooks.addListener(wrapper, 'selectstart', preventDefault);

  return () => {
    clearLongPress();
    for (const id of pointers.keys()) {
      try {
        if (overlayCanvas.hasPointerCapture(id)) {
          overlayCanvas.releasePointerCapture(id);
        }
      } catch {
        // Ignore
      }
    }
    pointers.clear();
  };
}

function inRect(
  x: number,
  y: number,
  r: { x: number; y: number; w: number; h: number },
): boolean {
  return x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;
}
