import { MessageSquarePlusIcon, XIcon } from "lucide-react";
import { Fragment, useRef, useState, type MouseEvent } from "react";
import { Segmented } from "../../platform/ui/components/segmented.js";
import { Button } from "../../platform/ui/components/ui/button.js";
import { Textarea } from "../../platform/ui/components/ui/textarea.js";
import { cn } from "../../platform/ui/lib/utils.js";
import { documentLines, hasContent, isPin, NOTE_TAGS, readLine, type LineNote, type NoteTag, type PinNote, type ReviewAnswer, type ReviewDocument, type ReviewHistory, type ReviewLine, type ReviewNote } from "./domain.js";

const TYPING_SAVE_DELAY_MS = 600;
type Change = (answer: ReviewAnswer, delay?: number) => void;
type Annotated = Readonly<{ title: string; answer: ReviewAnswer; previous: ReviewHistory[string] | undefined; editable: boolean; onChange: Change; onBlur: () => void }>;

const lineNotes = (answer: ReviewAnswer | undefined) => (answer?.notes ?? []).filter((note): note is LineNote => !isPin(note));
const pinNotes = (answer: ReviewAnswer | undefined) => (answer?.notes ?? []).filter(isPin);

/** Keeps a note only while it says something, and keeps the order in which Max wrote them. */
function withNote(answer: ReviewAnswer, note: ReviewNote): ReviewAnswer {
  const notes = answer.notes ?? [];
  if (!hasContent(note)) return withoutNote(answer, note.id);
  return { ...answer, notes: notes.some((other) => other.id === note.id) ? notes.map((other) => other.id === note.id ? note : other) : [...notes, note] };
}

const withoutNote = (answer: ReviewAnswer, id: string): ReviewAnswer => ({ ...answer, notes: (answer.notes ?? []).filter((note) => note.id !== id) });

/** A script, plan or draft: read it in one go, or go line by line and put notes on words, pick versions and rewrite. */
export function DocumentReview({ title, document, answer, previous, editable, onChange, onBlur }: Annotated & { document: ReviewDocument }) {
  const [view, setView] = useState<"lines" | "read">("lines");
  const [active, setActive] = useState<LineNote>();
  const lines = documentLines(document);
  const before = previous?.document ? new Map(documentLines(previous.document).map((line) => [line.id, line])) : undefined;
  const said = lineNotes(previous?.answer);
  const gone = said.filter((note) => !lines.some((line) => line.id === note.line));
  const versioned = lines.filter((line) => line.versions.length > 1);
  const everywhere = versioned.length > 1 ? versioned[0]!.versions.filter((version) => versioned.every((line) => line.versions.some((other) => other.id === version.id))) : [];

  function edit(note: LineNote, delay?: number) { setActive(note); onChange(withNote(answer, note), delay); }
  function open(line: string, version: string, text: string) { setActive({ id: crypto.randomUUID(), line, version, start: 0, end: text.length, quote: text, comment: "" }); }
  function pickVersion(targets: readonly ReviewLine[], version: string) {
    const on = targets.every((line) => answer.versions?.[line.id] === version), versions = { ...answer.versions };
    for (const line of targets) { if (on) delete versions[line.id]; else versions[line.id] = version; }
    onChange({ ...answer, versions });
  }

  return <div className="grid gap-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <Segmented label={`View of ${title}`} options={[["lines", "Line by line"], ["read", "Read through"]]} value={view} onValue={setView} />
      {editable && view === "lines" && everywhere.length ? <div role="group" aria-label="One version for every line" className="flex items-center gap-1 text-xs text-muted-foreground">All lines
        {everywhere.map((version) => <VersionButton key={version.id} id={version.id} on={versioned.every((line) => answer.versions?.[line.id] === version.id)} onClick={() => pickVersion(versioned, version.id)} />)}
      </div> : null}
    </div>

    {view === "read" ? <ReadThrough document={document} answer={answer} onLine={(line) => { setView("lines"); requestAnimationFrame(() => globalThis.document.getElementById(`line-${line}`)?.scrollIntoView({ block: "center" })); }} /> : <>
      {editable ? <p className="text-xs text-muted-foreground">Tap a line to put a note on it.</p> : null}
      {document.sections.map((section) => <section key={section.id} aria-label={section.title || undefined} className="grid gap-1">
        {section.title ? <h3 className="text-sm font-semibold text-muted-foreground">{section.title}</h3> : null}
        <ul className="divide-y">
          {section.lines.map((line) => {
            const old = before?.get(line.id);
            return <li key={line.id} id={`line-${line.id}`} className="grid gap-1.5 py-2.5">
              {line.versions.map((version) => <VersionRow key={version.id} line={line} version={version} picked={answer.versions?.[line.id] === version.id} passed={Boolean(answer.versions?.[line.id]) && answer.versions?.[line.id] !== version.id}
                notes={lineNotes(answer).filter((note) => note.line === line.id && note.version === version.id)} active={active?.line === line.id && active.version === version.id ? active : undefined} editable={editable}
                onPick={() => pickVersion([line], version.id)} onOpen={() => open(line.id, version.id, version.text)} onEdit={edit} onSelect={setActive}
                onRemove={(id) => { if (active?.id === id) setActive(undefined); onChange(withoutNote(answer, id)); }} onClose={() => { setActive(undefined); onBlur(); }} onBlur={onBlur} />)}
              {line.aside ? <p className="text-xs whitespace-pre-wrap text-muted-foreground">{line.aside}</p> : null}
              {before && !old ? <p className="text-xs font-medium text-positive">New line</p> : null}
              {old ? <Before was={readLine(old, { ...previous!.answer, notes: [] })} now={line.versions.map((version) => version.text)} /> : null}
              {said.filter((note) => note.line === line.id).map((note) => <SaidBefore key={note.id} note={note} />)}
            </li>;
          })}
        </ul>
      </section>)}
      {gone.length ? <section aria-label="Notes on lines that are gone" className="grid gap-1"><h3 className="text-xs font-semibold text-muted-foreground">Your notes on lines that are gone</h3>{gone.map((note) => <SaidBefore key={note.id} note={note} />)}</section> : null}
    </>}
  </div>;
}

/** The whole text as one piece, with the picked versions, cuts and rewrites in place. */
function ReadThrough({ document, answer, onLine }: { document: ReviewDocument; answer: ReviewAnswer; onLine: (line: string) => void }) {
  const noted = new Set(lineNotes(answer).map((note) => note.line));
  return <div className="rounded-lg bg-muted/40 p-4 text-lg leading-relaxed">
    {documentLines(document).map((line) => <Fragment key={line.id}><span onClick={() => onLine(line.id)} className={cn("cursor-pointer whitespace-pre-wrap", noted.has(line.id) && "underline decoration-primary/50 decoration-dotted underline-offset-4")}>{readLine(line, answer)}</span>{" "}</Fragment>)}
  </div>;
}

function VersionRow({ line, version, picked, passed, notes, active, editable, onPick, onOpen, onEdit, onSelect, onRemove, onClose, onBlur }: {
  line: ReviewLine; version: ReviewLine["versions"][number]; picked: boolean; passed: boolean; notes: readonly LineNote[]; active: LineNote | undefined; editable: boolean;
  onPick: () => void; onOpen: () => void; onEdit: (note: LineNote, delay?: number) => void; onSelect: (note: LineNote) => void; onRemove: (id: string) => void; onClose: () => void; onBlur: () => void;
}) {
  const several = line.versions.length > 1;
  return <div className="grid gap-1.5">
    <div className="flex items-start gap-2">
      {several ? <VersionButton id={version.id} on={picked} disabled={!editable} onClick={onPick} /> : null}
      <LineText text={version.text} notes={notes} active={active} editable={editable} faded={passed} onOpen={onOpen}
        onRange={(start, end) => { const range = { start, end, quote: version.text.slice(start, end) }; onSelect(active && !hasContent(active) ? { ...active, ...range } : { id: crypto.randomUUID(), line: line.id, version: version.id, comment: "", ...range }); }} />
      {editable ? <Button type="button" variant="ghost" size="icon" className="-my-1 shrink-0 text-muted-foreground" aria-label={`Add a note to: ${version.text.slice(0, 60)}`} onClick={onOpen}><MessageSquarePlusIcon aria-hidden="true" /></Button> : null}
    </div>
    {notes.filter((note) => note.id !== active?.id).map((note) => <NoteRow key={note.id} note={note} whole={note.quote === version.text} {...(editable ? { onOpen: () => onSelect(note), onRemove: () => onRemove(note.id) } : {})} />)}
    {active ? <NoteEditor key={active.id} note={active} kind="text" about={active.quote === version.text ? "Whole line. Tap a word to mark just that part." : `“${active.quote}”`} onBlur={onBlur} onClose={onClose} onRemove={() => onRemove(active.id)} onChange={(note, delay) => onEdit(note as LineNote, delay)} /> : null}
  </div>;
}

function VersionButton({ id, on, disabled, onClick }: { id: string; on: boolean; disabled?: boolean; onClick: () => void }) {
  return <button type="button" aria-pressed={on} aria-label={`Use version ${id.toUpperCase()}`} disabled={disabled} onClick={onClick} className="h-8 min-w-8 shrink-0 rounded-md border px-2 text-xs font-semibold text-muted-foreground uppercase hover:bg-accent aria-pressed:border-primary aria-pressed:bg-primary aria-pressed:text-primary-foreground">{id}</button>;
}

const TOKENS = /[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*|\s+|[^\s]/gu;

/** The words of a line. Dragging marks a part of it. On the open line a tap marks a word, and the next tap stretches to there. */
function LineText({ text, notes, active, editable, faded, onOpen, onRange }: { text: string; notes: readonly LineNote[]; active: LineNote | undefined; editable: boolean; faded: boolean; onOpen: () => void; onRange: (start: number, end: number) => void }) {
  const box = useRef<HTMLParagraphElement>(null);
  const [stretch, setStretch] = useState(false);
  const cuts = [...new Set([0, text.length, ...notes.flatMap((note) => [note.start, note.end])])].sort((one, other) => one - other);
  const parts = active
    ? [...text.matchAll(TOKENS)].map((token) => ({ start: token.index, end: token.index + token[0].length }))
    : cuts.slice(1).map((end, index) => ({ start: cuts[index]!, end }));

  function choose(event: MouseEvent) {
    const dragged = selectedRange(box.current);
    if (dragged) {
      // Whole words only, so a slightly short drag still quotes something readable.
      const words = [...text.matchAll(TOKENS)].filter((token) => token[0].trim() && token.index < dragged.end && token.index + token[0].length > dragged.start);
      window.getSelection()?.removeAllRanges();
      const first = words[0], last = words.at(-1);
      if (first && last) { setStretch(false); onRange(first.index, last.index + last[0].length); }
      return;
    }
    const word = (event.target as HTMLElement).closest<HTMLElement>("[data-word]");
    if (!active) { setStretch(false); onOpen(); return; }
    if (!word) return;
    const start = Number(word.dataset.word), end = start + word.textContent!.length;
    const extend = stretch && !hasContent(active);
    setStretch(!extend);
    onRange(extend ? Math.min(active.start, start) : start, extend ? Math.max(active.end, end) : end);
  }

  return <p ref={box} onClick={editable ? choose : undefined} className={cn("min-w-0 flex-1 py-1 text-base leading-relaxed whitespace-pre-wrap", editable && "cursor-pointer", faded && "text-muted-foreground")}>
    {parts.map(({ start, end }) => <span key={start} data-word={active && text.slice(start, end).trim() ? start : undefined} className={cn(
      notes.some((note) => note.start <= start && note.end >= end) && "bg-warning/15 underline decoration-warning decoration-2 underline-offset-4",
      active && active.start <= start && active.end >= end && "bg-primary/20")}>{text.slice(start, end)}</span>)}
  </p>;
}

function selectedRange(box: HTMLElement | null): { start: number; end: number } | undefined {
  const selection = window.getSelection();
  if (!box || !selection || selection.isCollapsed || !selection.rangeCount) return undefined;
  const range = selection.getRangeAt(0);
  if (!box.contains(range.startContainer) || !box.contains(range.endContainer)) return undefined;
  const lead = document.createRange();
  lead.selectNodeContents(box);
  lead.setEnd(range.startContainer, range.startOffset);
  const start = lead.toString().length;
  return { start, end: start + range.toString().length };
}

function NoteEditor({ note, kind, about, onChange, onRemove, onClose, onBlur }: { note: ReviewNote; kind: "text" | "image"; about: string; onChange: (note: ReviewNote, delay?: number) => void; onRemove: () => void; onClose: () => void; onBlur: () => void }) {
  const words = isPin(note) ? undefined : note;
  function toggle(tag: NoteTag) {
    const { tag: current, ...rest } = note;
    onChange(current === tag ? rest as ReviewNote : { ...rest, tag } as ReviewNote);
  }
  return <div role="group" aria-label="Note" className="grid gap-2.5 rounded-lg border border-primary/40 bg-background p-3">
    <p className="text-sm text-muted-foreground">{about}</p>
    <div role="group" aria-label="What is it about?" className="flex flex-wrap gap-1.5">
      {(Object.keys(NOTE_TAGS) as NoteTag[]).filter((tag) => NOTE_TAGS[tag].on === "both" || NOTE_TAGS[tag].on === kind).map((tag) => <button key={tag} type="button" aria-pressed={note.tag === tag} onClick={() => toggle(tag)}
        className="min-h-9 rounded-full border px-3 text-sm hover:bg-accent aria-pressed:border-primary aria-pressed:bg-primary aria-pressed:text-primary-foreground">{NOTE_TAGS[tag].label}</button>)}
    </div>
    <Textarea value={note.comment} onChange={(event) => onChange({ ...note, comment: event.target.value }, TYPING_SAVE_DELAY_MS)} onBlur={onBlur} maxLength={4000} rows={2} aria-label="Note" placeholder={note.tag === "question" ? "What do you want to know?" : "Say more (optional)"} />
    {words?.rewrite !== undefined ? <div className="grid gap-1"><label className="text-xs font-medium" htmlFor={`rewrite-${note.id}`}>Your wording</label>
      <Textarea id={`rewrite-${note.id}`} value={words.rewrite} onChange={(event) => onChange({ ...words, rewrite: event.target.value }, TYPING_SAVE_DELAY_MS)} onBlur={onBlur} maxLength={4000} rows={2} /></div> : null}
    <div className="flex flex-wrap items-center gap-2">
      {words && words.rewrite === undefined ? <Button type="button" variant="outline" size="sm" onClick={() => onChange({ ...words, rewrite: words.quote })}>Write it yourself</Button> : null}
      {hasContent(note) ? <Button type="button" variant="ghost" size="sm" onClick={onRemove}>Remove note</Button> : null}
      <Button type="button" size="sm" className="ml-auto" onClick={onClose}>{hasContent(note) ? "Done" : "Close"}</Button>
    </div>
  </div>;
}

function NoteSummary({ note, whole }: { note: ReviewNote; whole: boolean }) {
  return <>
    {!isPin(note) && !whole ? <span className="text-muted-foreground">“{note.quote}” </span> : null}
    {note.tag ? <span className="font-medium">{NOTE_TAGS[note.tag].label}</span> : null}
    {note.tag && note.comment ? " · " : null}{note.comment}
    {!isPin(note) && note.rewrite !== undefined ? <span className="block"><span className="text-muted-foreground">Your wording: </span>{note.rewrite || "(cut)"}</span> : null}
  </>;
}

function NoteRow({ note, whole, onOpen, onRemove }: { note: ReviewNote; whole: boolean; onOpen?: () => void; onRemove?: () => void }) {
  return <div className="flex items-start gap-1 border-l-2 border-warning pl-3 text-sm">
    {onOpen ? <button type="button" onClick={onOpen} className="min-h-8 min-w-0 flex-1 py-1 text-left whitespace-pre-wrap hover:underline"><NoteSummary note={note} whole={whole} /></button> : <p className="min-w-0 flex-1 whitespace-pre-wrap"><NoteSummary note={note} whole={whole} /></p>}
    {onRemove ? <Button type="button" variant="ghost" size="icon-sm" className="shrink-0 text-muted-foreground" aria-label="Remove this note" onClick={onRemove}><XIcon aria-hidden="true" /></Button> : null}
  </div>;
}

function SaidBefore({ note }: { note: ReviewNote }) {
  return <p className="border-l-2 pl-3 text-xs whitespace-pre-wrap text-muted-foreground">You said: <NoteSummary note={note} whole={false} /></p>;
}

/** The line as it was, with the words that are gone struck through. */
function Before({ was, now }: { was: string; now: readonly string[] }) {
  if (now.includes(was)) return null;
  const kept = keptWords(was, now[0]!);
  return <p className="text-xs whitespace-pre-wrap text-muted-foreground">Was: {kept.map(({ text, kept }, index) => kept ? <span key={index}>{text}</span> : <del key={index} className="decoration-destructive">{text}</del>)}</p>;
}

/** Marks which words of `was` are still there in `now`, in order (longest common subsequence). */
function keptWords(was: string, now: string): { text: string; kept: boolean }[] {
  const one = was.match(/\S+\s*/g) ?? [], other = (now.match(/\S+/g) ?? []), same = (a: number, b: number) => one[a]!.trim() === other[b];
  const length = Array.from({ length: one.length + 1 }, () => new Array<number>(other.length + 1).fill(0));
  for (let a = one.length - 1; a >= 0; a--) for (let b = other.length - 1; b >= 0; b--) length[a]![b] = same(a, b) ? length[a + 1]![b + 1]! + 1 : Math.max(length[a + 1]![b]!, length[a]![b + 1]!);
  let b = 0;
  return one.map((text, a) => {
    while (b < other.length && !same(a, b) && length[a]![b + 1]! > length[a + 1]![b]!) b++;
    const kept = b < other.length && same(a, b);
    if (kept) b++;
    return { text, kept };
  });
}

/** A picture with numbered notes on spots. Tapping it puts a note there. */
export function PictureReview({ title, src, answer, previous, editable, onChange, onBlur }: Annotated & { src: string }) {
  const [active, setActive] = useState<PinNote>();
  const notes = pinNotes(answer), before = pinNotes(previous?.answer);
  const shown = active && !notes.some((note) => note.id === active.id) ? [...notes, active] : notes;
  const picture = <img src={src} alt={`Picture for ${title}`} loading="lazy" className="max-h-[32rem] max-w-full rounded-lg bg-muted" />;

  function place(event: MouseEvent<HTMLButtonElement>) {
    const box = event.currentTarget.getBoundingClientRect(), share = (value: number) => Math.min(1, Math.max(0, Math.round(value * 1000) / 1000));
    // A keyboard press has no position, so its note starts in the middle.
    const spot = event.detail ? { x: share((event.clientX - box.left) / box.width), y: share((event.clientY - box.top) / box.height) } : { x: .5, y: .5 };
    setActive({ id: crypto.randomUUID(), comment: "", ...spot });
  }
  function remove(id: string) { if (active?.id === id) setActive(undefined); onChange(withoutNote(answer, id)); }

  return <div className="grid gap-2">
    <div className="relative mx-auto w-fit max-w-full">
      {editable ? <button type="button" className="block cursor-crosshair" aria-label={`Put a note on the picture for ${title}`} onClick={place}>{picture}</button> : picture}
      {shown.map((note, index) => <button key={note.id} type="button" disabled={!editable} aria-label={`Note ${index + 1}`} onClick={() => setActive(note)} style={{ left: `${note.x * 100}%`, top: `${note.y * 100}%` }}
        className={cn("absolute flex size-7 -translate-1/2 items-center justify-center rounded-full border-2 border-background bg-primary text-xs font-semibold text-primary-foreground shadow", active?.id === note.id && "ring-2 ring-primary")}>{index + 1}</button>)}
    </div>
    <p className="flex flex-wrap justify-between gap-2 text-xs text-muted-foreground">{editable ? <span>Tap the picture to put a note there.</span> : null}<a href={src} target="_blank" rel="noreferrer" className="underline-offset-4 hover:underline">Open full size</a></p>
    {shown.map((note, index) => note.id === active?.id
      ? <NoteEditor key={note.id} note={active} kind="image" about={`Note ${index + 1}`} onBlur={onBlur} onRemove={() => remove(note.id)} onClose={() => { setActive(undefined); onBlur(); }} onChange={(next, delay) => { setActive(next as PinNote); onChange(withNote(answer, next), delay); }} />
      : <div key={note.id} className="flex gap-2 text-sm"><span className="pt-1 tabular-nums text-muted-foreground">{index + 1}</span><div className="min-w-0 flex-1"><NoteRow note={note} whole {...(editable ? { onOpen: () => setActive(note), onRemove: () => remove(note.id) } : {})} /></div></div>)}
    {before.map((note) => <SaidBefore key={note.id} note={note} />)}
  </div>;
}
