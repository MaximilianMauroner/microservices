import { ListIcon, SquareIcon } from "lucide-react";
import { useSyncExternalStore } from "react";
import { Button } from "../../platform/ui/components/ui/button.js";
import { Key } from "./keys.js";

/** One question at a time over the whole page, or every review below the other. */
export type AnswerMode = "steps" | "list";

const STORAGE_KEY = "reviews-answer-mode";
const listeners = new Set<() => void>();
/** Holds the choice when the browser stores nothing. */
let chosen: AnswerMode | undefined;

function read(): AnswerMode {
  try { return window.localStorage.getItem(STORAGE_KEY) === "list" ? "list" : chosen ?? "steps"; } catch { return chosen ?? "steps"; }
}

export function setAnswerMode(mode: AnswerMode) {
  chosen = mode;
  try { window.localStorage.setItem(STORAGE_KEY, mode); } catch { /* It then lasts until the page is loaded again. */ }
  for (const listener of listeners) listener();
}

export function useAnswerMode(): AnswerMode {
  return useSyncExternalStore((listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, read, () => "steps");
}

export function ModeButton({ mode }: { mode: AnswerMode }) {
  return <Button type="button" variant="ghost" size="sm" className="text-muted-foreground max-sm:h-11" onClick={() => setAnswerMode(mode === "steps" ? "list" : "steps")}>
    {mode === "steps" ? <ListIcon aria-hidden="true" /> : <SquareIcon aria-hidden="true" />}{mode === "steps" ? "List" : "One by one"}<Key>L</Key></Button>;
}
