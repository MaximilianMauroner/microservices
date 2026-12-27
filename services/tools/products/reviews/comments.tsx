import { XIcon } from "lucide-react";
import type { KeyboardEvent } from "react";
import { Button } from "../../platform/ui/components/ui/button.js";
import { Textarea } from "../../platform/ui/components/ui/textarea.js";
import { hasContent, isPin, NOTE_TAGS, type LineNote, type NoteTag, type ReviewAnswer, type ReviewHistory, type ReviewNote, type ReviewReplies } from "./domain.js";

const TYPING_SAVE_DELAY_MS = 600;
export type Change = (answer: ReviewAnswer, delay?: number) => void;
export type Annotated = Readonly<{ title: string; answer: ReviewAnswer; previous: ReviewHistory[string] | undefined; replies: ReviewReplies; editable: boolean; onChange: Change; onBlur: () => void }>;

export const lineNotes = (answer: ReviewAnswer | undefined) => (answer?.notes ?? []).filter((note): note is LineNote => !isPin(note));
export const pinNotes = (answer: ReviewAnswer | undefined) => (answer?.notes ?? []).filter(isPin);

/** Keeps a note only while it says something, and keeps the order in which Max wrote them. */
export function withNote(answer: ReviewAnswer, note: ReviewNote): ReviewAnswer {
  const notes = answer.notes ?? [];
  if (!hasContent(note)) return withoutNote(answer, note.id);
  return { ...answer, notes: notes.some((other) => other.id === note.id) ? notes.map((other) => other.id === note.id ? note : other) : [...notes, note] };
}

export const withoutNote = (answer: ReviewAnswer, id: string): ReviewAnswer => ({ ...answer, notes: (answer.notes ?? []).filter((note) => note.id !== id) });

/** The open comment takes the keys, so that no letter is taken for a shortcut. An old one opens without the keyboard of a phone. */
export function focusEditor(editor: HTMLElement | null | undefined, note: ReviewNote) {
  (hasContent(note) ? editor : editor?.querySelector("textarea"))?.focus({ preventScroll: true });
}

export function NoteEditor({ note, kind, about, canSuggest = false, onChange, onRemove, onClose, onBlur }: { note: ReviewNote; kind: "text" | "image"; about: string; canSuggest?: boolean; onChange: (note: ReviewNote, delay?: number) => void; onRemove: () => void; onClose: () => void; onBlur: () => void }) {
  const words = isPin(note) ? undefined : note;
  function toggle(tag: NoteTag) {
    const { tag: current, ...rest } = note;
    onChange(current === tag ? rest as ReviewNote : { ...rest, tag } as ReviewNote);
  }
  const finish = (event: KeyboardEvent) => { if (event.key === "Escape" || (event.key === "Enter" && (event.metaKey || event.ctrlKey))) { event.preventDefault(); onClose(); } };
  return <div role="group" aria-label="Comment" data-note-editor="" tabIndex={-1} onKeyDown={finish} className="grid gap-2.5 rounded-lg border border-primary/40 bg-background p-3 shadow-lg outline-none max-lg:rounded-b-none">
    <p className="line-clamp-2 border-l-2 border-warning pl-2 text-xs whitespace-pre-wrap text-muted-foreground">{about}</p>
    <Textarea value={note.comment} onChange={(event) => onChange({ ...note, comment: event.target.value }, TYPING_SAVE_DELAY_MS)} onBlur={onBlur} maxLength={4000} rows={2} aria-label="Comment" placeholder={note.tag === "question" ? "What do you want to know?" : "Comment"} />
    {words?.rewrite !== undefined ? <div className="grid gap-1"><label className="text-xs font-medium" htmlFor={`rewrite-${note.id}`}>Replace with</label>
      <Textarea id={`rewrite-${note.id}`} value={words.rewrite} onChange={(event) => onChange({ ...words, rewrite: event.target.value }, TYPING_SAVE_DELAY_MS)} onBlur={onBlur} maxLength={4000} rows={2} /></div> : null}
    <div role="group" aria-label="Label (optional)" className="flex flex-wrap gap-1">
      {(Object.keys(NOTE_TAGS) as NoteTag[]).filter((tag) => NOTE_TAGS[tag].on === "both" || NOTE_TAGS[tag].on === kind).map((tag) => <button key={tag} type="button" aria-pressed={note.tag === tag} onClick={() => toggle(tag)}
        className="min-h-9 rounded-full border px-2.5 text-xs hover:bg-accent aria-pressed:border-primary aria-pressed:bg-primary aria-pressed:text-primary-foreground lg:min-h-7">{NOTE_TAGS[tag].label}</button>)}
    </div>
    <div className="flex flex-wrap items-center gap-2">
      {words && canSuggest && words.rewrite === undefined ? <Button type="button" variant="outline" size="sm" onClick={() => onChange({ ...words, rewrite: words.quote })}>Suggest an edit</Button> : null}
      {hasContent(note) ? <Button type="button" variant="ghost" size="sm" onClick={onRemove}>Delete</Button> : null}
      <Button type="button" size="sm" className="ml-auto" onClick={onClose}>{hasContent(note) ? "Done" : "Cancel"}</Button>
    </div>
  </div>;
}

export function CommentText({ note }: { note: ReviewNote }) {
  return <>
    {!isPin(note) ? <span className="mb-1 line-clamp-2 border-l-2 border-warning pl-2 text-xs whitespace-pre-wrap text-muted-foreground">{note.quote}</span> : null}
    {note.tag ? <span className="font-medium">{NOTE_TAGS[note.tag].label}</span> : null}{note.tag && note.comment ? ": " : null}{note.comment}
    {!isPin(note) && note.rewrite !== undefined ? <span className="block"><span className="text-muted-foreground">{note.rewrite ? "Replace with: " : "Delete these words"}</span>{note.rewrite}</span> : null}
  </>;
}

const Reply = ({ text }: { text: string | undefined }) => text ? <p className="border-l-2 border-positive pl-2 whitespace-pre-wrap"><span className="text-muted-foreground">Agent: </span>{text}</p> : null;

export function Comment({ note, reply, onOpen, onRemove }: { note: ReviewNote; reply?: string | undefined; onOpen?: () => void; onRemove?: () => void }) {
  return <div className="flex items-start gap-1 rounded-lg border bg-background p-3 text-sm">
    <div className="grid min-w-0 flex-1 gap-1.5">
      {onOpen ? <button type="button" onClick={onOpen} className="text-left whitespace-pre-wrap"><CommentText note={note} /></button> : <p className="whitespace-pre-wrap"><CommentText note={note} /></p>}
      <Reply text={reply} />
    </div>
    {onRemove ? <Button type="button" variant="ghost" size="icon-sm" className="-m-1 shrink-0 text-muted-foreground" aria-label="Delete this comment" onClick={onRemove}><XIcon aria-hidden="true" /></Button> : null}
  </div>;
}

export function OldComment({ note, round, reply }: { note: ReviewNote; round: number; reply?: string | undefined }) {
  return <div className="grid gap-1.5 rounded-lg border border-dashed p-3 text-sm text-muted-foreground"><p className="whitespace-pre-wrap"><span className="mb-1 block text-xs font-medium">You, in round {round}</span><CommentText note={note} /></p><Reply text={reply} /></div>;
}
