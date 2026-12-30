import { useEffect, useEffectEvent, type ReactNode } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "../../platform/ui/components/ui/dialog.js";
import { cn } from "../../platform/ui/lib/utils.js";

type Shortcuts = readonly (readonly [string, readonly (readonly [string, string])[]])[];
const LARGE = ["Large pictures", [["1 – 9", "Show a version"], ["← →", "Previous or next version"], ["Enter", "Pick the version on the screen"], ["B", "Side by side"], ["Z", "Real size"]]] as const;
const REVIEWS = [["J K", "Next or previous review"], ["L", "One by one, or the list"], ["S", "Snooze"], ["D", "Dismiss"], ["I", "Bring back a snoozed review"], ["U", "Undo"]] as const;
const AROUND = [["F", "Next folder"], ["H", "First review of the inbox"], ["Esc", "Leave a text field, or go back"], ["?", "Show these shortcuts"]] as const;

const SHORTCUTS: Record<"steps" | "list", Shortcuts> = {
  steps: [
    ["Look", [["1 – 9", "Show a version, or mark an answer"], ["← →", "Previous or next version. On a score without versions: lower or higher"], ["− +", "Lower or higher score"], ["B", "All versions side by side"], ["V", "View the pictures large"]]],
    ["Decide", [["Enter", "Take what is shown or marked, and go on"], ["R", "Write a comment"], ["Ctrl ↵", "In a comment: go on (⌘ on a Mac)"], ["C", "I need more context"]]],
    ["Go", [["↑ ↓", "Previous or next question, without an answer"], ["Space", "Scroll down"]]],
    ["Put in order", [["1 – 9", "Mark a line"], ["Shift ↑ ↓", "Move it"], ["N", "Not now, or put it back"]]],
    LARGE, ["Reviews", REVIEWS], ["Around", AROUND]
  ],
  list: [
    ["Answer", [["1 – 9", "Pick an answer and go to the next question"], ["← →", "Previous or next question"], ["Enter", "Next question without an answer"], ["R", "Write a comment"], ["Ctrl ↵", "In a comment: next question. After the last one: send (⌘ on a Mac)"], ["C", "I need more context"], ["X", "Switch to the next version on the same spot"], ["V", "View the pictures large"]]],
    LARGE, ["Reviews", REVIEWS], ["Around", AROUND]
  ]
};

/** Anything that opens over the page takes the keys for itself. */
const OVER_THE_PAGE = ["dialog", "alert-dialog", "sheet", "dropdown-menu", "popover"].map((name) => `[data-slot=${name}-content]`).join();

/**
 * Page shortcuts. `onKey` gets "send" for Ctrl or Cmd with Enter, "enter", "escape", "up", "down", "moveup" and "movedown" for these arrows without and with Shift, or the plain character, and returns true when it used the key.
 * The left and right arrows are the same as [ and ], which need AltGr or Option on many keyboards.
 * Text fields keep every key except those two, and a comment that is being written closes itself with both.
 */
export function useKeys(onKey: (key: string) => boolean) {
  const handle = useEffectEvent((event: KeyboardEvent) => {
    const target = event.target instanceof HTMLElement ? event.target : document.body;
    const bracket = event.key === "[" || event.key === "]";
    if (event.defaultPrevented || event.isComposing || (event.altKey && !bracket) || document.querySelector(OVER_THE_PAGE) || target.closest("[data-note-editor]")) return;
    const field = target.matches("input:not([type=checkbox], [type=radio]), textarea, select, [contenteditable]");
    // It plays and stops a video that has the focus. One without other versions also has the arrows for its own time.
    if (target.matches("video") && (event.key === " " || (/^Arrow(Left|Right)$/.test(event.key) && target.dataset.version === undefined))) return;
    const send = event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.shiftKey;
    // AltGr counts as Ctrl with Alt on Windows.
    if (!send && (event.ctrlKey || event.metaKey) && !(bracket && event.altKey)) return;
    if (event.key === "Escape" && field) {
      // The question keeps the focus, so Tab and the other keys go on from there.
      const question = target.closest<HTMLElement>("[data-question]");
      if (question) question.focus({ preventScroll: true }); else target.blur();
      return;
    }
    // Sending from a comment is on purpose. The project and kind selects belong to no review.
    if (field && (!send || target.matches("select"))) return;
    if (event.repeat && !/^[jk]$/.test(event.key)) return;
    // A control keeps its own Enter, and a group of options its arrows.
    if (event.key === "Enter" && !send && (event.shiftKey || target.closest("button, a, video, summary, [role=button], [role=checkbox], [role=radio]"))) return;
    const vertical = event.key === "ArrowUp" ? "up" : event.key === "ArrowDown" ? "down" : undefined;
    if (event.key.startsWith("Arrow") && ((event.shiftKey && !vertical) || target.closest("[role=radiogroup], [role=menu]"))) return;
    const key = send ? "send" : vertical ? event.shiftKey ? `move${vertical}` : vertical : event.key === "Escape" ? "escape" : event.key === "Enter" ? "enter" : event.key === "ArrowLeft" ? "[" : event.key === "ArrowRight" ? "]" : event.key.length === 1 ? event.shiftKey && /[a-z]/i.test(event.key) ? undefined : event.key.toLowerCase() : undefined;
    if (key && onKey(key)) event.preventDefault();
  });
  useEffect(() => {
    // The capture phase comes before a dialog closes on Escape, so that Escape does not also leave the page.
    const listen = (event: KeyboardEvent) => handle(event);
    window.addEventListener("keydown", listen, true);
    return () => window.removeEventListener("keydown", listen, true);
  }, []);
}

/** A key next to the control it works for. Phones have no keyboard to show it for. */
export function Key({ children, className }: { children: ReactNode; className?: string }) {
  return <kbd aria-hidden="true" className={cn("hidden h-4.5 min-w-4.5 items-center justify-center rounded-sm bg-foreground/10 px-1 font-mono text-[0.6875rem] font-medium text-muted-foreground lg:inline-flex", className)}>{children}</kbd>;
}

export function ShortcutsDialog({ mode, open, onOpenChange }: { mode: "steps" | "list"; open: boolean; onOpenChange: (open: boolean) => void }) {
  return <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent className="sm:max-w-2xl">
      <DialogHeader><DialogTitle>Keyboard shortcuts</DialogTitle></DialogHeader>
      <div className="gap-x-10 sm:columns-2">
        {SHORTCUTS[mode].map(([title, keys]) => <section key={title} className="mb-6 break-inside-avoid"><h3 className="mb-2 font-semibold">{title}</h3>
          <dl className="grid grid-cols-[auto_1fr] items-baseline gap-x-3 gap-y-2">
            {keys.map(([key, text]) => <div key={key} className="contents"><dt><kbd className="inline-flex min-w-14 justify-center rounded-md bg-muted px-1.5 py-0.5 font-mono text-xs">{key}</kbd></dt><dd>{text}</dd></div>)}
          </dl></section>)}
      </div>
    </DialogContent>
  </Dialog>;
}
