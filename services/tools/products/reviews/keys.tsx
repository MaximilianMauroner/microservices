import { useEffect, useEffectEvent, type ReactNode } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "../../platform/ui/components/ui/dialog.js";
import { cn } from "../../platform/ui/lib/utils.js";

const SHORTCUTS = [
  ["J K", "Next or previous review"], ["1 – 9", "Pick an answer, or a snooze time"], ["[ ]", "Previous or next question"], ["Ctrl ↵", "Send (⌘ ↵ on a Mac)"], ["R", "Write a comment"],
  ["S", "Snooze"], ["D", "Dismiss"], ["B", "Bring back a snoozed review"], ["U", "Undo"], ["F", "Next folder"], ["H", "Back to the top of the inbox"], ["Esc", "Leave a text field, or go back to the inbox"], ["?", "Show these shortcuts"]
] as const;

/** Anything that opens over the page takes the keys for itself. */
const OVER_THE_PAGE = ["dialog", "alert-dialog", "sheet", "dropdown-menu", "popover"].map((name) => `[data-slot=${name}-content]`).join();

/**
 * Page shortcuts. `onKey` gets "send" for Ctrl or Cmd with Enter, "escape", or the plain character, and returns true when it used the key.
 * Text fields keep every key except those two, and a comment that is being written closes itself with both.
 */
export function useKeys(onKey: (key: string) => boolean) {
  const handle = useEffectEvent((event: KeyboardEvent) => {
    const target = event.target instanceof HTMLElement ? event.target : document.body;
    if (event.isComposing || event.altKey || document.querySelector(OVER_THE_PAGE) || target.closest("[data-note-editor]")) return;
    const field = target.matches("input:not([type=checkbox], [type=radio]), textarea, select, [contenteditable]");
    const send = event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.shiftKey;
    if (!send && (event.ctrlKey || event.metaKey)) return;
    if (event.key === "Escape" && field) { target.blur(); return; }
    // Sending from a comment is on purpose. The project and kind selects belong to no review.
    if (field && (!send || target.matches("select"))) return;
    if (event.repeat && !/^[jk]$/.test(event.key)) return;
    const key = send ? "send" : event.key === "Escape" ? "escape" : event.key.length === 1 ? event.shiftKey && /[a-z]/i.test(event.key) ? undefined : event.key.toLowerCase() : undefined;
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

export function ShortcutsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  return <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent>
      <DialogHeader><DialogTitle>Keyboard shortcuts</DialogTitle></DialogHeader>
      <dl className="grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-2.5">
        {SHORTCUTS.map(([key, text]) => <div key={key} className="contents"><dt><kbd className="inline-flex min-w-14 justify-center rounded-md bg-muted px-1.5 py-0.5 font-mono text-xs">{key}</kbd></dt><dd>{text}</dd></div>)}
      </dl>
    </DialogContent>
  </Dialog>;
}
