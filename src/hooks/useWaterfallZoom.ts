import { useCallback, useEffect, useRef, useState } from "react";
import {
  IDENTITY_VIEW,
  panHorizontalView,
  zoomHorizontalViewAt,
  zoomHorizontalViewByRatio,
  type HorizontalView,
} from "../utils/waterfallZoom";

interface UseWaterfallZoomOptions {
  containerRef: React.RefObject<HTMLDivElement | null>;
  /** Must be true while the container is mounted so listeners re-attach across conditional renders. */
  active: boolean;
  onViewChange?: (view: HorizontalView) => void;
}

const DRAG_THRESHOLD_PX = 4;

/**
 * Shared cursor-anchored wheel zoom, drag-to-pan, and touch pinch/pan state for
 * spectrum + waterfall canvases. Coalesces rapid wheel/move events to one React
 * state update per animation frame while keeping `viewRef` and `viewDirtyRef`
 * synchronously up to date for the canvas draw loop.
 */
export function useWaterfallZoom({ containerRef, active, onViewChange }: UseWaterfallZoomOptions) {
  const [view, setView] = useState<HorizontalView>(IDENTITY_VIEW);
  const [isDragging, setIsDragging] = useState(false);

  const viewRef = useRef<HorizontalView>(IDENTITY_VIEW);
  const pendingViewRef = useRef<HorizontalView | null>(null);
  const viewDirtyRef = useRef(false);
  const rafIdRef = useRef<number | null>(null);

  const isDraggingRef = useRef(false);
  const didDragRef = useRef(false);
  const dragStartRef = useRef({ mx: 0, start: 0, width: 1 });
  const lastTouchDistRef = useRef<number | null>(null);
  const onViewChangeRef = useRef(onViewChange);
  onViewChangeRef.current = onViewChange;

  const scheduleView = useCallback((next: HorizontalView) => {
    const current = pendingViewRef.current ?? viewRef.current;
    if (next.start === current.start && next.span === current.span) return;
    pendingViewRef.current = next;
    viewRef.current = next;
    viewDirtyRef.current = true;
    onViewChangeRef.current?.(next);
    if (rafIdRef.current == null) {
      rafIdRef.current = requestAnimationFrame(() => {
        rafIdRef.current = null;
        if (pendingViewRef.current) {
          setView(pendingViewRef.current);
          pendingViewRef.current = null;
        }
      });
    }
  }, []);

  useEffect(() => () => {
    if (rafIdRef.current != null) cancelAnimationFrame(rafIdRef.current);
  }, []);

  const resetZoom = useCallback(() => {
    if (rafIdRef.current != null) {
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
    pendingViewRef.current = null;
    viewRef.current = IDENTITY_VIEW;
    viewDirtyRef.current = true;
    setView(IDENTITY_VIEW);
    onViewChangeRef.current?.(IDENTITY_VIEW);
  }, []);

  const consumeDidDrag = useCallback(() => {
    const dragged = didDragRef.current;
    didDragRef.current = false;
    return dragged;
  }, []);

  useEffect(() => {
    if (!active) return;
    const el = containerRef.current;
    if (!el) return;

    const onWheel = (e: WheelEvent) => {
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0) return;
      const base = pendingViewRef.current ?? viewRef.current;

      // Trackpad horizontal swipe pans when already zoomed in.
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        if (base.span >= 1 || e.deltaX === 0) return;
        e.preventDefault();
        scheduleView(panHorizontalView(base.start, base.span, -e.deltaX, rect.width));
        return;
      }

      if (e.deltaY === 0) return;
      e.preventDefault();
      const cursorFrac = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
      scheduleView(zoomHorizontalViewAt(base, cursorFrac, e.deltaY < 0));
    };

    const onMouseDown = (e: MouseEvent) => {
      if (e.button !== 0) return;
      didDragRef.current = false;
      const base = pendingViewRef.current ?? viewRef.current;
      if (base.span >= 1) return;
      const rect = el.getBoundingClientRect();
      isDraggingRef.current = true;
      setIsDragging(true);
      dragStartRef.current = {
        mx: e.clientX,
        start: base.start,
        width: rect.width || 1,
      };
    };

    const onMouseMove = (e: MouseEvent) => {
      if (!isDraggingRef.current) return;
      const dx = e.clientX - dragStartRef.current.mx;
      if (Math.abs(dx) > DRAG_THRESHOLD_PX) didDragRef.current = true;
      const currentSpan = (pendingViewRef.current ?? viewRef.current).span;
      scheduleView(panHorizontalView(dragStartRef.current.start, currentSpan, dx, dragStartRef.current.width));
    };

    const onMouseUp = () => {
      if (!isDraggingRef.current) return;
      isDraggingRef.current = false;
      setIsDragging(false);
    };

    const touchDist = (t: TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);

    const onTouchStart = (e: TouchEvent) => {
      didDragRef.current = false;
      const base = pendingViewRef.current ?? viewRef.current;
      if (e.touches.length === 2) {
        e.preventDefault();
        isDraggingRef.current = false;
        setIsDragging(false);
        lastTouchDistRef.current = touchDist(e.touches);
      } else if (e.touches.length === 1 && base.span < 1) {
        // Do not preventDefault here so taps still synthesize click/dblclick;
        // touchmove calls preventDefault only once horizontal drag passes threshold.
        const rect = el.getBoundingClientRect();
        isDraggingRef.current = true;
        dragStartRef.current = {
          mx: e.touches[0].clientX,
          start: base.start,
          width: rect.width || 1,
        };
      }
    };

    const onTouchMove = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        e.preventDefault();
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0) return;
        const d = touchDist(e.touches);
        const prev = lastTouchDistRef.current ?? d;
        lastTouchDistRef.current = d;
        if (prev <= 0) return;
        const midX = (e.touches[0].clientX + e.touches[1].clientX) / 2 - rect.left;
        const cursorFrac = Math.min(1, Math.max(0, midX / rect.width));
        const base = pendingViewRef.current ?? viewRef.current;
        scheduleView(zoomHorizontalViewByRatio(base, cursorFrac, d / prev));
      } else if (e.touches.length === 1 && isDraggingRef.current) {
        const dx = e.touches[0].clientX - dragStartRef.current.mx;
        if (!didDragRef.current && Math.abs(dx) <= DRAG_THRESHOLD_PX) return;
        if (!didDragRef.current) {
          didDragRef.current = true;
          setIsDragging(true);
        }
        e.preventDefault();
        const currentSpan = (pendingViewRef.current ?? viewRef.current).span;
        scheduleView(panHorizontalView(dragStartRef.current.start, currentSpan, dx, dragStartRef.current.width));
      }
    };

    const onTouchEnd = (e: TouchEvent) => {
      const wasPinching = lastTouchDistRef.current !== null;
      if (e.touches.length < 2) lastTouchDistRef.current = null;
      if (e.touches.length !== 1 || wasPinching) {
        isDraggingRef.current = false;
        setIsDragging(false);
      }
    };

    const onTouchCancel = () => {
      lastTouchDistRef.current = null;
      isDraggingRef.current = false;
      setIsDragging(false);
    };

    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("mousedown", onMouseDown);
    document.addEventListener("mousemove", onMouseMove);
    document.addEventListener("mouseup", onMouseUp);
    el.addEventListener("touchstart", onTouchStart, { passive: false });
    el.addEventListener("touchmove", onTouchMove, { passive: false });
    el.addEventListener("touchend", onTouchEnd);
    el.addEventListener("touchcancel", onTouchCancel);

    return () => {
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("mousemove", onMouseMove);
      document.removeEventListener("mouseup", onMouseUp);
      el.removeEventListener("touchstart", onTouchStart);
      el.removeEventListener("touchmove", onTouchMove);
      el.removeEventListener("touchend", onTouchEnd);
      el.removeEventListener("touchcancel", onTouchCancel);
      isDraggingRef.current = false;
      lastTouchDistRef.current = null;
      setIsDragging(false);
    };
  }, [active, containerRef, scheduleView]);

  return {
    view,
    viewRef,
    viewDirtyRef,
    isDragging,
    isZoomed: view.span < 1,
    resetZoom,
    consumeDidDrag,
  };
}
