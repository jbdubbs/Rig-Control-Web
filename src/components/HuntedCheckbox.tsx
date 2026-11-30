import { cn } from "../utils";

interface HuntedCheckboxProps {
  checked: boolean;
  onToggle: () => void;
  /** Station shown in the aria-label, e.g. the activator callsign. */
  station: string;
  testId: string;
  /** Full Tailwind class (so the compiler sees it), e.g. "accent-emerald-500". */
  accent: string;
}

/** First-column "Already Hunted" checkbox for the spot tables (#138). Never a tune target. */
export function HuntedCheckbox({ checked, onToggle, station, testId, accent }: HuntedCheckboxProps) {
  return (
    <td className="px-2 py-1 w-px">
      <input
        type="checkbox"
        checked={checked}
        onChange={onToggle}
        aria-label={`Mark ${station} as already hunted`}
        title={checked ? "Hunted today. Untick to clear." : "Mark as already hunted"}
        data-testid={testId}
        className={cn("w-3 h-3 cursor-pointer align-middle", accent)}
      />
    </td>
  );
}

/** Non-sortable header cell for the hunted column. */
export function HuntedHeaderCell() {
  return (
    <th
      className="px-2 py-1.5 text-left text-[0.5625rem] uppercase text-muted select-none border-b border-line w-px"
      title="Already hunted"
      aria-label="Already hunted"
    >
      ✓
    </th>
  );
}
