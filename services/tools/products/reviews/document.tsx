import { MessageSquarePlusIcon } from "lucide-react";
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { Segmented } from "../../platform/ui/components/segmented.js";
import { Button } from "../../platform/ui/components/ui/button.js";
import { cn } from "../../platform/ui/lib/utils.js";
import { Comment, lineNotes, NoteEditor, OldComment, withNote, withoutNote, type Annotated } from "./comments.js";
import { documentLines, hasContent, noteSpans, readLine, type LineAnchor, type LineNote, type ReviewAnswer, type ReviewDocument, type ReviewLine } from "./domain.js";

/**
 * A script, plan or draft as one page. Selecting any words offers a comment, which stays beside them in the margin,
 * or in a sheet at the bottom of a phone. Suggested edits show in the text.
 */
export function DocumentReview({ title, document: text, answer, previous, replies, editable, onChange, onBlur }: Annotated & { document: ReviewDocument }) {
  const prose = useRef<HTMLDivElement>(null), margin = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<"comment" | "read">("comment");
  const [active, setActive] = useState<LineNote>();
  const [picked, setPicked] = useState<Picked>();
  const lines = documentLines(text);
  const written = lineNotes(answer);
  const notes = active && !written.some((note) => note.id === active.id) ? [...written, active] : written;
  const before = previous?.document ? new Map(documentLines(previous.document).map((line) => [line.id, line])) : undefined;
  const said = lineNotes(previous?.answer), here = (note: LineNote) => lines.some((line) => line.id === note.line), gone = said.filter((note) => !here(note));
  const versioned = lines.filter((line) => line.versions.length > 1);
  const everywhere = versioned.length > 1 ? versioned[0]!.versions.filter((version) => versioned.every((line) => line.versions.some((other) => other.id === version.id))) : [];
  const place = (note: LineNote) => lines.findIndex((line) => line.id === note.line) * 1e6 + note.start;
  const cards = [...said.filter(here).map((note) => ({ note, old: true })), ...notes.map((note) => ({ note, old: false }))].sort((one, other) => place(one.note) - place(other.note));

  function comment(anchor: LineAnchor & { quote: string }) {
    setActive({ id: crypto.randomUUID(), comment: "", ...anchor });
    setPicked(undefined);
    window.getSelection()?.removeAllRanges();
  }
  function remove(id: string) { if (active?.id === id) setActive(undefined); onChange(withoutNote(answer, id)); }
  function pickVersion(targets: readonly ReviewLine[], version: string) {
    const on = targets.every((line) => answer.versions?.[line.id] === version), versions = { ...answer.versions };
    for (const line of targets) { if (on) delete versions[line.id]; else versions[line.id] = version; }
    onChange({ ...answer, versions });
  }

  useEffect(() => {
    if (!editable || view !== "comment") return;
    let timer: ReturnType<typeof setTimeout>;
    // A tap on the Comment button can clear the selection first, so the button stays for a moment.
    const follow = () => { clearTimeout(timer); const found = selectedWords(prose.current); if (found) setPicked(found); else timer = setTimeout(() => setPicked(undefined), 300); };
    const shortcut = (event: globalThis.KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || !event.altKey || event.code !== "KeyM") return;
      const found = selectedWords(prose.current);
      if (found) { event.preventDefault(); comment(found.anchor); }
    };
    document.addEventListener("selectionchange", follow);
    document.addEventListener("keydown", shortcut);
    return () => { clearTimeout(timer); document.removeEventListener("selectionchange", follow); document.removeEventListener("keydown", shortcut); };
  }, [editable, view]);

  useLayoutEffect(() => {
    const words = prose.current, area = margin.current;
    if (!words || !area) return;
    const arrange = () => placeCards(words, area, active?.id);
    arrange();
    const watch = new ResizeObserver(arrange);
    watch.observe(words);
    for (const card of area.querySelectorAll("[data-card]")) watch.observe(card);
    return () => watch.disconnect();
  });

  // Runs after the cards are in place, so the page does not jump to where the new card was first drawn.
  useLayoutEffect(() => {
    if (!active) return;
    if (!hasContent(active)) margin.current?.querySelector<HTMLElement>(`[data-card="${active.id}"] textarea`)?.focus({ preventScroll: true });
    const mark = prose.current?.querySelector(`[data-notes~="${active.id}"]`);
    // The sheet covers the lower half of a phone.
    if (mark && window.matchMedia("(width < 64rem)").matches && mark.getBoundingClientRect().bottom > window.innerHeight * .4) mark.scrollIntoView({ block: "start" });
  }, [active?.id]);

  return <div className="grid gap-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <Segmented label={`View of ${title}`} options={[["comment", "Comment"], ["read", "Read with my edits"]]} value={view} onValue={setView} />
      {editable && view === "comment" && everywhere.length ? <div role="group" aria-label="One version for every line" className="flex items-center gap-1 text-xs text-muted-foreground">All lines
        {everywhere.map((version) => <VersionButton key={version.id} id={version.id} on={versioned.every((line) => answer.versions?.[line.id] === version.id)} onClick={() => pickVersion(versioned, version.id)} />)}
      </div> : null}
    </div>

    {view === "read" ? <ReadThrough document={text} answer={answer} /> : <>
      {editable ? <p className="text-xs text-muted-foreground">Select any words to comment on them.</p> : null}
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_17rem] xl:grid-cols-[minmax(0,1fr)_20rem]">
        <div ref={prose} className="relative min-w-0">
          {text.sections.map((section) => <section key={section.id} aria-label={section.title || undefined} className="mb-5">
            {section.title ? <h3 className="mb-1 text-lg font-semibold">{section.title}</h3> : null}
            {section.lines.map((line) => {
              const old = before?.get(line.id);
              return <div key={line.id} data-paragraph={line.id} className="mb-3 grid gap-1">
                {line.versions.map((version) => <div key={version.id} className="group flex items-start gap-2">
                  {line.versions.length > 1 ? <VersionButton id={version.id} on={answer.versions?.[line.id] === version.id} disabled={!editable} onClick={() => pickVersion([line], version.id)} /> : null}
                  <Paragraph document={text} line={line.id} version={version} notes={notes} activeId={active?.id} faded={Boolean(answer.versions?.[line.id]) && answer.versions?.[line.id] !== version.id} onOpen={setActive} />
                  {editable ? <Button type="button" variant="ghost" size="icon-sm" className="shrink-0 text-muted-foreground lg:opacity-0 lg:group-hover:opacity-100 lg:focus-visible:opacity-100" aria-label={`Comment on: ${version.text.slice(0, 60)}`}
                    onClick={() => comment({ line: line.id, version: version.id, start: 0, end: version.text.length, quote: version.text })}><MessageSquarePlusIcon aria-hidden="true" /></Button> : null}
                </div>)}
                {line.aside ? <p className="text-sm whitespace-pre-wrap text-muted-foreground italic">{line.aside}</p> : null}
                {before && !old ? <p className="text-xs font-medium text-positive">New</p> : null}
                {old ? <Before was={readLine(previous!.document!, old, { ...previous!.answer, notes: [] })} now={line.versions.map((version) => version.text)} /> : null}
              </div>;
            })}
          </section>)}
          {picked ? <Button type="button" style={{ "--top": `${picked.top}px` } as CSSProperties} className="z-20 h-11 shadow-lg max-lg:fixed max-lg:inset-x-4 max-lg:bottom-20 lg:absolute lg:top-(--top) lg:right-0 lg:h-9"
            onPointerDown={(event) => event.preventDefault()} onClick={() => comment(picked.anchor)}><MessageSquarePlusIcon aria-hidden="true" />Comment</Button> : null}
        </div>
        <div ref={margin} role="group" aria-label="Comments" className="grid content-start gap-2 lg:relative lg:block lg:min-h-(--fill)">
          {cards.map(({ note, old }) => <div key={note.id} data-card={note.id} data-anchor={old ? `[data-paragraph="${note.line}"]` : `[data-notes~="${note.id}"]`} className={cn("lg:absolute lg:inset-x-0 lg:top-(--top)", !old && active?.id === note.id && "z-10 max-lg:fixed max-lg:inset-x-0 max-lg:bottom-0 max-lg:z-30 max-lg:max-h-[60dvh] max-lg:overflow-y-auto")}>
            {old ? <OldComment note={note} round={previous!.round} reply={previous!.replies[note.id]} />
              : editable && active?.id === note.id ? <NoteEditor note={active} kind="text" about={active.quote} canSuggest={!active.to} onBlur={onBlur} onClose={() => { setActive(undefined); onBlur(); }} onRemove={() => remove(note.id)}
                onChange={(next, delay) => { setActive(next as LineNote); onChange(withNote(answer, next), delay); }} />
                : <Comment note={note} reply={replies[note.id]} {...(editable ? { onOpen: () => setActive(note), onRemove: () => remove(note.id) } : {})} />}
          </div>)}
        </div>
      </div>
      {gone.length ? <section aria-label="Comments on text that is gone" className="grid gap-2"><h3 className="text-xs font-semibold text-muted-foreground">Your comments on text that is gone</h3>{gone.map((note) => <OldComment key={note.id} note={note} round={previous!.round} reply={previous!.replies[note.id]} />)}</section> : null}
    </>}
  </div>;
}

type Picked = Readonly<{ anchor: LineAnchor & { quote: string }; top: number }>;

/** The selected words, without the spaces around them. A selection can run over several paragraphs. */
function selectedWords(prose: HTMLElement | null): Picked | undefined {
  const selection = window.getSelection();
  if (!prose || !selection || selection.isCollapsed || !selection.rangeCount) return undefined;
  const range = selection.getRangeAt(0);
  if (!prose.contains(range.startContainer)) return undefined;
  const parts = [...prose.querySelectorAll<HTMLElement>("[data-line]")].filter((element) => range.intersectsNode(element)).map((element) => {
    const words = element.textContent ?? "";
    let start = offsetIn(element, range.startContainer, range.startOffset) ?? 0, end = offsetIn(element, range.endContainer, range.endOffset) ?? words.length;
    while (start < end && !words[start]!.trim()) start++;
    while (end > start && !words[end - 1]!.trim()) end--;
    return { line: element.dataset.line!, version: element.dataset.version!, start, end, quote: words.slice(start, end) };
  }).filter((part) => part.end > part.start);
  const first = parts[0], last = parts.at(-1);
  if (!first || !last) return undefined;
  return {
    anchor: { line: first.line, version: first.version, start: first.start, end: last.end, quote: parts.map((part) => part.quote).join("\n"), ...(first === last ? {} : { to: { line: last.line, version: last.version } }) },
    top: range.getBoundingClientRect().top - prose.getBoundingClientRect().top
  };
}

function offsetIn(element: HTMLElement, node: Node, offset: number): number | undefined {
  if (!element.contains(node)) return undefined;
  const lead = document.createRange();
  lead.selectNodeContents(element);
  lead.setEnd(node, offset);
  return lead.toString().length;
}

/** Puts each card beside its words. The open card gets its exact place, and the others move out of its way. */
function placeCards(words: HTMLElement, area: HTMLElement, activeId: string | undefined) {
  const base = area.getBoundingClientRect().top, gap = 8;
  const cards = [...area.querySelectorAll<HTMLElement>("[data-card]")].map((element) => ({
    element, height: element.offsetHeight, top: Math.max(0, (words.querySelector(element.dataset.anchor!)?.getBoundingClientRect().top ?? base) - base)
  }));
  const open = Math.max(0, cards.findIndex((card) => card.element.dataset.card === activeId));
  for (let index = open + 1; index < cards.length; index++) cards[index]!.top = Math.max(cards[index]!.top, cards[index - 1]!.top + cards[index - 1]!.height + gap);
  for (let index = open - 1; index >= 0; index--) cards[index]!.top = Math.min(cards[index]!.top, cards[index + 1]!.top - cards[index]!.height - gap);
  // Too many cards above the open one: everything moves down rather than over the heading.
  const missing = Math.max(0, -(cards[0]?.top ?? 0));
  for (const card of cards) card.element.style.setProperty("--top", `${card.top + missing}px`);
  const last = cards.at(-1);
  area.style.setProperty("--fill", `${last ? last.top + missing + last.height : 0}px`);
}

/** One paragraph with its highlights. A suggested edit is struck through and followed by the new words, which cannot be selected. */
function Paragraph({ document: text, line, version, notes, activeId, faded, onOpen }: { document: ReviewDocument; line: string; version: ReviewLine["versions"][number]; notes: readonly LineNote[]; activeId: string | undefined; faded: boolean; onOpen: (note: LineNote) => void }) {
  const spans = notes.flatMap((note) => noteSpans(text, note).filter((span) => span.line === line && span.version === version.id).map((span) => ({ ...span, note })));
  const cuts = [...new Set([0, version.text.length, ...spans.flatMap((span) => [span.start, span.end])])].sort((one, other) => one - other);
  return <p data-line={line} data-version={version.id} className={cn("min-w-0 flex-1 text-base leading-relaxed whitespace-pre-wrap selection:bg-primary/25", faded && "text-muted-foreground")}>
    {cuts.slice(1).map((end, index) => {
      const start = cuts[index]!, words = version.text.slice(start, end);
      const over = spans.filter((span) => span.start <= start && span.end >= end);
      if (!over.length) return <span key={start}>{words}</span>;
      const suggestion = over.find((span) => span.end === end && span.note.rewrite && span.note.rewrite !== span.note.quote)?.note.rewrite;
      const replaced = over.some(({ note }) => note.tag === "cut" || (note.rewrite !== undefined && note.rewrite !== note.quote));
      const nearest = over.reduce((one, other) => other.note.quote.length < one.note.quote.length ? other : one).note;
      return <Fragment key={start}>
        <mark data-notes={over.map((span) => span.note.id).join(" ")} onClick={() => { if (window.getSelection()?.isCollapsed !== false) onOpen(nearest); }}
          className={cn("cursor-pointer scroll-mt-24 rounded-xs bg-warning/20 text-inherit", over.some((span) => span.note.id === activeId) && "bg-warning/45", replaced && "line-through decoration-destructive")}>{words}</mark>
        {suggestion ? <span aria-hidden="true" data-insert={` ${suggestion}`} className="text-positive after:content-[attr(data-insert)]" /> : null}
      </Fragment>;
    })}
  </p>;
}

/** The whole text as one piece, with the picked versions, cuts and suggested edits in place. */
function ReadThrough({ document: text, answer }: { document: ReviewDocument; answer: ReviewAnswer }) {
  return <div className="max-w-2xl text-lg leading-relaxed whitespace-pre-wrap">{documentLines(text).map((line) => readLine(text, line, answer)).filter(Boolean).join(" ")}</div>;
}

function VersionButton({ id, on, disabled, onClick }: { id: string; on: boolean; disabled?: boolean; onClick: () => void }) {
  return <button type="button" aria-pressed={on} aria-label={`Use version ${id.toUpperCase()}`} disabled={disabled} onClick={onClick} className="h-8 min-w-8 shrink-0 rounded-md border px-2 text-xs font-semibold text-muted-foreground uppercase select-none hover:bg-accent aria-pressed:border-primary aria-pressed:bg-primary aria-pressed:text-primary-foreground">{id}</button>;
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
