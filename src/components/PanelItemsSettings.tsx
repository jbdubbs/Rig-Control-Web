import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Settings, X } from "lucide-react";
import type { RigExtraCapabilities } from "../types";
import type { ItemPrefs } from "../hooks/useItemPrefs";
import {
  isButtonVisible,
  isLevelVisible,
  listButtons,
  listLevels,
  type PanelVariant,
} from "../utils/controlsRegistry";

interface Row {
  key: string;
  label: string;
  group: string;
  checked: boolean;
}

interface Section {
  id: "controls" | "rflevels";
  heading: string;
  prefs: ItemPrefs;
  rows: Row[];
}

const GROUP_ORDER = ["Transmit", "Receive", "CW", "Offsets & tone", "Other"];

function groupRows(rows: Row[]): { group: string; rows: Row[] }[] {
  const groups = new Map<string, Row[]>();
  for (const r of rows) groups.set(r.group, [...(groups.get(r.group) ?? []), r]);
  return GROUP_ORDER.filter((g) => groups.has(g)).map((g) => ({ group: g, rows: groups.get(g)! }));
}

// Header action for the Controls / RF Levels panels (#134): a gear that opens a checkbox dialog
// choosing which buttons and sliders the panel shows. Choices are per user and per layout, kept in
// the browser (useItemPrefs). New items only appear for rigs that advertise them. On the phone
// layout the two panels share one header, so one dialog carries both sections. The dialog is
// portaled and fixed so the panel's overflow-hidden chrome can't clip it.
export default function PanelItemsSettings({
  variant,
  caps,
  controlsPrefs,
  rfLevelsPrefs,
}: {
  variant: PanelVariant;
  caps: RigExtraCapabilities;
  controlsPrefs?: ItemPrefs;
  rfLevelsPrefs?: ItemPrefs;
}) {
  const [isOpen, setIsOpen] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setIsOpen(false);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [isOpen]);

  const sections: Section[] = [];
  if (controlsPrefs) {
    sections.push({
      id: "controls",
      heading: "Buttons",
      prefs: controlsPrefs,
      rows: listButtons(caps).map((d) => ({
        key: d.key,
        label: d.label,
        group: d.group,
        checked: isButtonVisible(d, controlsPrefs.overrides, variant),
      })),
    });
  }
  if (rfLevelsPrefs) {
    sections.push({
      id: "rflevels",
      heading: "Sliders",
      prefs: rfLevelsPrefs,
      rows: listLevels(caps).map((d) => ({
        key: d.key,
        label: d.label,
        group: d.group,
        checked: isLevelVisible(d, rfLevelsPrefs.overrides),
      })),
    });
  }

  const testId = controlsPrefs ? "controls-settings-button" : "rflevels-settings-button";
  const label = controlsPrefs && rfLevelsPrefs
    ? "Customize controls and sliders"
    : controlsPrefs ? "Customize controls" : "Customize sliders";

  return (
    <>
      <button
        type="button"
        onClick={() => setIsOpen(true)}
        data-testid={testId}
        title={label}
        aria-label={label}
        className="p-1 rounded transition-colors text-muted hover:text-ink"
      >
        <Settings size={13} />
      </button>
      {isOpen &&
        createPortal(
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
            onPointerDown={(e) => {
              if (e.target === e.currentTarget) setIsOpen(false);
            }}
          >
            <div
              role="dialog"
              aria-label={label}
              data-testid="panel-items-dialog"
              className="w-full max-w-sm max-h-[80vh] flex flex-col rounded-2xl bg-panel border border-line shadow-2xl text-xs"
            >
              <div className="flex items-center justify-between p-4 pb-2">
                <div className="flex items-center gap-2 font-bold uppercase text-muted">
                  <Settings size={14} />
                  {label}
                </div>
                <button
                  type="button"
                  onClick={() => setIsOpen(false)}
                  aria-label="Close"
                  className="p-1 rounded text-muted hover:text-ink"
                >
                  <X size={14} />
                </button>
              </div>
              <div className="overflow-y-auto px-4 pb-2 space-y-4">
                {sections.map((section) => (
                  <div key={section.id} className="space-y-2">
                    <div className="font-bold uppercase text-ink">{section.heading}</div>
                    {groupRows(section.rows).map(({ group, rows }) => (
                      <fieldset key={group} className="space-y-1">
                        <legend className="text-[0.625rem] uppercase text-faint">{group}</legend>
                        <div className="grid grid-cols-1 gap-x-4 gap-y-1">
                          {rows.map((row) => (
                            <label key={row.key} className="flex items-center justify-between gap-2 cursor-pointer">
                              <span className="text-ink">{row.label}</span>
                              <input
                                type="checkbox"
                                data-testid={`${section.id}-item-${row.key}`}
                                checked={row.checked}
                                onChange={(e) => section.prefs.setVisible(row.key, e.target.checked)}
                                className="accent-emerald-500"
                              />
                            </label>
                          ))}
                        </div>
                      </fieldset>
                    ))}
                  </div>
                ))}
              </div>
              <div className="p-4 pt-2 border-t border-line">
                <button
                  type="button"
                  data-testid="panel-items-reset"
                  onClick={() => sections.forEach((s) => s.prefs.reset())}
                  className="text-muted hover:text-ink underline"
                >
                  Reset to defaults
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </>
  );
}
