import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, fireEvent, cleanup, within } from "@testing-library/react";
import PanelItemsSettings from "./PanelItemsSettings";
import type { ItemPrefs } from "../hooks/useItemPrefs";
import type { RigExtraCapabilities } from "../types";

const CAPS: RigExtraCapabilities = {
  funcs: ["VOX", "COMP"],
  levels: { MICGAIN: { min: 0, max: 1, step: 0.01 } },
  ctcssTones: [],
};

const prefs = (over: Partial<ItemPrefs> = {}): ItemPrefs => ({
  overrides: {},
  setVisible: vi.fn(),
  reset: vi.fn(),
  ...over,
});

afterEach(cleanup);

function open() {
  fireEvent.click(screen.getByRole("button", { name: /Customize/ }));
  return screen.getByTestId("panel-items-dialog");
}

describe("PanelItemsSettings", () => {
  it("lists the original buttons ticked and the rig's new buttons unticked, omitting unsupported ones", () => {
    render(<PanelItemsSettings variant="compact" caps={CAPS} controlsPrefs={prefs()} />);
    const dialog = open();
    expect(within(dialog).getByTestId("controls-item-ptt")).toBeChecked();
    expect(within(dialog).getByTestId("controls-item-vox")).not.toBeChecked();
    expect(within(dialog).getByTestId("controls-item-proc")).not.toBeChecked();
    expect(within(dialog).queryByTestId("controls-item-mon")).toBeNull();
    expect(within(dialog).queryByTestId("rflevels-item-MICGAIN")).toBeNull();
  });

  it("applies the phone defaults (no PTT) and reflects saved choices", () => {
    render(<PanelItemsSettings variant="phone" caps={CAPS} controlsPrefs={prefs({ overrides: { vox: true } })} />);
    const dialog = open();
    expect(within(dialog).getByTestId("controls-item-ptt")).not.toBeChecked();
    expect(within(dialog).getByTestId("controls-item-vox")).toBeChecked();
  });

  it("reports a tick through setVisible", () => {
    const controlsPrefs = prefs();
    render(<PanelItemsSettings variant="compact" caps={CAPS} controlsPrefs={controlsPrefs} />);
    fireEvent.click(within(open()).getByTestId("controls-item-vox"));
    expect(controlsPrefs.setVisible).toHaveBeenCalledWith("vox", true);
  });

  it("shows both sections when given both prefs, and Reset clears both", () => {
    const controlsPrefs = prefs();
    const rfLevelsPrefs = prefs();
    render(<PanelItemsSettings variant="phone" caps={CAPS} controlsPrefs={controlsPrefs} rfLevelsPrefs={rfLevelsPrefs} />);
    const dialog = open();
    expect(within(dialog).getByTestId("controls-item-vox")).toBeInTheDocument();
    expect(within(dialog).getByTestId("rflevels-item-MICGAIN")).toBeInTheDocument();

    fireEvent.click(within(dialog).getByTestId("panel-items-reset"));
    expect(controlsPrefs.reset).toHaveBeenCalled();
    expect(rfLevelsPrefs.reset).toHaveBeenCalled();
  });

  it("closes on Escape", () => {
    render(<PanelItemsSettings variant="compact" caps={CAPS} controlsPrefs={prefs()} />);
    open();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByTestId("panel-items-dialog")).toBeNull();
  });
});
