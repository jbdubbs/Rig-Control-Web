import { X } from "lucide-react";
import { cn } from "../utils";

export type NoticeTone = "red" | "amber" | "blue";

export const noticeToneClasses: Record<NoticeTone, string> = {
  red: "bg-red-900/40 border-red-500/60 text-red-300",
  amber: "bg-amber-900/40 border-amber-500/60 text-amber-300",
  blue: "bg-blue-900/40 border-blue-500/60 text-blue-300",
};

const actionToneClasses: Record<NoticeTone, string> = {
  red: "bg-red-500 hover:bg-red-400 text-white",
  amber: "bg-amber-500 hover:bg-amber-400 text-white",
  blue: "bg-blue-500 hover:bg-blue-400 text-white",
};

export type NoticeActionSpec = { label: string; testId: string } & (
  | { onClick: () => void; href?: undefined }
  | { href: string; onClick?: undefined }
);

/** The single action on a header notice: a button, or a new-tab link when it has an `href`. */
export function NoticeAction({ action, tone, compact }: { action: NoticeActionSpec; tone: NoticeTone; compact?: boolean }) {
  const cls = cn("flex-shrink-0 rounded", compact ? "px-1.5" : "px-2 py-0.5", actionToneClasses[tone]);
  if (action.href) {
    return (
      <a href={action.href} target="_blank" rel="noopener noreferrer" data-testid={action.testId} className={cls}>
        {action.label}
      </a>
    );
  }
  return (
    <button onClick={action.onClick} data-testid={action.testId} className={cls}>
      {action.label}
    </button>
  );
}

export function NoticeDismiss({ dismiss }: { dismiss: { label: string; onClick: () => void; testId: string } }) {
  return (
    <button
      onClick={dismiss.onClick}
      data-testid={dismiss.testId}
      aria-label={dismiss.label}
      title={dismiss.label}
      className="flex-shrink-0 rounded p-0.5 hover:bg-white/10"
    >
      <X className="w-3.5 h-3.5" aria-hidden="true" />
    </button>
  );
}
