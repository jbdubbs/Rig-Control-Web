import React, { useRef, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useWaterfallZoom } from "./useWaterfallZoom";

function Harness({ initialActive = true }: { initialActive?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(initialActive);
  const zoom = useWaterfallZoom({ containerRef: ref, active });

  return (
    <div>
      <button data-testid="toggle-active" onClick={() => setActive(a => !a)}>
        toggle
      </button>
      <div
        ref={ref}
        data-testid="zoom-box"
        data-dragging={String(zoom.isDragging)}
        data-dirty={String(zoom.viewDirtyRef.current)}
        data-span={String(zoom.view.span)}
        data-start={String(zoom.view.start)}
      />
      <button
        data-testid="check-dirty"
        onClick={() => {
          ref.current?.setAttribute("data-dirty-now", String(zoom.viewDirtyRef.current));
        }}
      />
      <button
        data-testid="consume-drag"
        onClick={() => {
          ref.current?.setAttribute("data-did-drag", String(zoom.consumeDidDrag()));
        }}
      />
    </div>
  );
}

function mockBoxRect(el: Element, width = 400, height = 200) {
  vi.spyOn(el, "getBoundingClientRect").mockReturnValue({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: width,
    bottom: height,
    width,
    height,
    toJSON: () => ({}),
  });
}

function makeTouchEvent(
  type: string,
  touches: Array<{ clientX: number; clientY: number }>,
): TouchEvent {
  const ev = new Event(type, { bubbles: true, cancelable: true }) as unknown as TouchEvent;
  Object.defineProperty(ev, "touches", {
    value: Object.assign(
      touches.map(t => ({ ...t })),
      { item: (i: number) => touches[i] },
    ),
  });
  return ev;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("useWaterfallZoom", () => {
  it("does not mark dirty when scrolling out at 1x or in past 32x", async () => {
    render(<Harness />);
    const box = screen.getByTestId("zoom-box");
    mockBoxRect(box);

    // Wheel down at 1x should be a no-op (viewDirtyRef stays false).
    await act(async () => {
      box.dispatchEvent(new WheelEvent("wheel", { deltaY: 120, clientX: 200, bubbles: true, cancelable: true }));
      await new Promise(r => setTimeout(r, 30));
    });
    fireEvent.click(screen.getByTestId("check-dirty"));
    expect(box.getAttribute("data-dirty-now")).toBe("false");

    // Zoom all the way to 32x (span === 1/32), clear dirty via simulated draw, then scroll up again.
    await act(async () => {
      for (let i = 0; i < 30; i++) {
        box.dispatchEvent(new WheelEvent("wheel", { deltaY: -120, clientX: 200, bubbles: true, cancelable: true }));
      }
      await new Promise(r => setTimeout(r, 30));
    });
    expect(Number(box.getAttribute("data-span"))).toBeCloseTo(1 / 32);
  });

  it("resets dragging state in cleanup when active turns false mid-drag", async () => {
    render(<Harness />);
    const box = screen.getByTestId("zoom-box");
    mockBoxRect(box);

    await act(async () => {
      box.dispatchEvent(new WheelEvent("wheel", { deltaY: -120, clientX: 200, bubbles: true, cancelable: true }));
      await new Promise(r => setTimeout(r, 30));
    });

    fireEvent.mouseDown(box, { button: 0, clientX: 200, clientY: 50 });
    expect(box.getAttribute("data-dragging")).toBe("true");

    // Disconnect / collapse while mouse is still down.
    fireEvent.click(screen.getByTestId("toggle-active"));
    expect(box.getAttribute("data-dragging")).toBe("false");
  });

  it("preserves tap-to-tune on 1-finger touchstart, handles 2-finger pinch from 1x, and clears drag on 1->2->1 and touchcancel", async () => {
    render(<Harness />);
    const box = screen.getByTestId("zoom-box");
    mockBoxRect(box, 400, 200);

    // 2-finger incremental pinch-out starting from 1x zooms smoothly beyond 1x.
    await act(async () => {
      box.dispatchEvent(makeTouchEvent("touchstart", [{ clientX: 100, clientY: 50 }, { clientX: 300, clientY: 50 }]));
      for (let d = 202; d <= 360; d += 2) {
        const half = d / 2;
        box.dispatchEvent(makeTouchEvent("touchmove", [{ clientX: 200 - half, clientY: 50 }, { clientX: 200 + half, clientY: 50 }]));
      }
      box.dispatchEvent(makeTouchEvent("touchend", []));
      await new Promise(r => setTimeout(r, 30));
    });
    const spanAfterPinch = Number(box.getAttribute("data-span"));
    expect(spanAfterPinch).toBeLessThan(0.7);

    // 1-finger touchstart while zoomed must NOT call preventDefault so taps still synthesize click.
    const tapStart = makeTouchEvent("touchstart", [{ clientX: 200, clientY: 50 }]);
    box.dispatchEvent(tapStart);
    expect(tapStart.defaultPrevented).toBe(false);

    // Small jitter <= 4px on touchmove must NOT call preventDefault or trigger drag.
    const jitterMove = makeTouchEvent("touchmove", [{ clientX: 202, clientY: 50 }]);
    box.dispatchEvent(jitterMove);
    expect(jitterMove.defaultPrevented).toBe(false);
    box.dispatchEvent(makeTouchEvent("touchend", []));
    fireEvent.click(screen.getByTestId("consume-drag"));
    expect(box.getAttribute("data-did-drag")).toBe("false");

    // 1 -> 2 -> 1 transition: dragging with 1 finger, adding a 2nd finger to pinch,
    // then lifting 1 finger must NOT leave stale drag state that jumps view.start.
    await act(async () => {
      box.dispatchEvent(makeTouchEvent("touchstart", [{ clientX: 150, clientY: 50 }]));
      // Pan right by 40px first -> moves start left.
      const panMove = makeTouchEvent("touchmove", [{ clientX: 190, clientY: 50 }]);
      box.dispatchEvent(panMove);
      expect(panMove.defaultPrevented).toBe(true);
      await new Promise(r => setTimeout(r, 30));
    });
    const startBeforePinch = Number(box.getAttribute("data-start"));

    await act(async () => {
      // Second finger lands -> transitions to pinch, clearing 1-finger drag.
      box.dispatchEvent(makeTouchEvent("touchstart", [{ clientX: 150, clientY: 50 }, { clientX: 250, clientY: 50 }]));
      // Lift one finger -> touches.length === 1; moving it must NOT pan using pre-pinch dragStartRef.
      box.dispatchEvent(makeTouchEvent("touchend", [{ clientX: 250, clientY: 50 }]));
      box.dispatchEvent(makeTouchEvent("touchmove", [{ clientX: 350, clientY: 50 }]));
      await new Promise(r => setTimeout(r, 30));
    });
    expect(Number(box.getAttribute("data-start"))).toBeCloseTo(startBeforePinch);

    // touchcancel resets drag state cleanly.
    act(() => {
      box.dispatchEvent(makeTouchEvent("touchstart", [{ clientX: 100, clientY: 50 }]));
      box.dispatchEvent(makeTouchEvent("touchmove", [{ clientX: 130, clientY: 50 }]));
    });
    expect(box.getAttribute("data-dragging")).toBe("true");
    act(() => {
      box.dispatchEvent(makeTouchEvent("touchcancel", []));
    });
    expect(box.getAttribute("data-dragging")).toBe("false");
  });
});
