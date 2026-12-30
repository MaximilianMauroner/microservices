import { Button } from "../../platform/ui/components/ui/button.js";
import { CommentText, pinNotes } from "./comments.js";
import { answerLabel, documentLines, hasAnswer, isOwnVideo, NOTE, type Draft, type ReviewAnswer, type ReviewItem } from "./domain.js";
import { pictureAddress } from "./pictures.js";
import { Video } from "./videos.js";

/** Both versions of a draft that was changed in two places. Nothing is replaced until Max picks one. Without an `item` it is the note. */
export function ChangedElsewhere({ id, roundId, item, saved, here, onChoose }: { id: string; roundId: string; item?: ReviewItem; saved: Draft; here: Draft; onChoose: (version: "here" | "saved") => void }) {
  const what = item ? "answer" : "note";
  return <section id={id} role="alert" aria-label={`Two versions of this ${what}`} className="mb-3 grid scroll-mt-32 gap-3 rounded-lg border border-warning p-3 text-sm">
    <p className="font-medium">You also changed this {what} in another tab or on another device. Which one counts?</p>
    <div className="grid gap-3 sm:grid-cols-2">
      <div className="grid content-between gap-2"><div className="grid gap-1"><h4 className="text-xs text-muted-foreground">Saved there</h4><Version item={item} draft={saved} roundId={roundId} /></div>
        <Button type="button" variant="outline" className="w-fit max-sm:h-11" onClick={() => onChoose("saved")}>Use the saved one</Button></div>
      <div className="grid content-between gap-2"><div className="grid gap-1"><h4 className="text-xs text-muted-foreground">On this page, not saved</h4><Version item={item} draft={here} roundId={roundId} /></div>
        <Button type="button" variant="outline" className="w-fit max-sm:h-11" onClick={() => onChoose("here")}>Use this page's</Button></div>
    </div>
  </section>;
}

/** What Max wrote here after the review was sent in another tab or on another device. No agent gets it, so he can copy it. */
export function NotSent({ items, drafts, onDiscard }: { items: readonly ReviewItem[]; drafts: ReadonlyMap<string, Draft>; onDiscard: () => void }) {
  return <section role="alert" aria-label="Not sent" className="mb-6 grid gap-3 rounded-lg border border-warning p-3 text-sm">
    <p className="font-medium">This review was sent in another tab or on another device. What you wrote here was not part of it.</p>
    {[...drafts].map(([key, draft]) => { const item = items.find((other) => other.id === key);
      return <div key={key} className="grid gap-1"><h4 className="text-xs text-muted-foreground">{key === NOTE ? "Anything about the whole review" : item?.title}</h4><Version item={item} draft={draft} /></div>; })}
    <Button type="button" variant="outline" className="w-fit max-sm:h-11" onClick={onDiscard}>Delete what was not sent</Button>
  </section>;
}

/** With a `roundId` it shows the pictures. After a Send, the ones that were not part of it no longer exist. */
function Version({ item, draft, roundId }: { item: ReviewItem | undefined; draft: Draft; roundId?: string }) {
  if (!item || typeof draft === "string") return <p className="whitespace-pre-wrap">{draft ? String(draft) : "No note"}</p>;
  if (!draft || !hasAnswer(draft)) return <p>No answer</p>;
  const label = answerLabel(item, draft), lines = documentLines(item.document).filter((line) => draft.versions?.[line.id]);
  return <>
    {label ? <p className="font-medium">{label}</p> : null}
    {draft.comment ? <p className="whitespace-pre-wrap">{draft.comment}</p> : null}
    {lines.length ? <p>{lines.map((line) => { const id = draft.versions![line.id]!; return `Version ${id.toUpperCase()}: ${line.versions.find((version) => version.id === id)?.text ?? ""}`; }).join(" · ")}</p> : null}
    {draft.notes?.map((note) => <p key={note.id} className="whitespace-pre-wrap"><CommentText note={note} /></p>)}
    {roundId ? <Pictures roundId={roundId} item={item} answer={draft} /> : null}
  </>;
}

/** The screenshots that Max added, and every picture with a comment on a spot. */
function Pictures({ roundId, item, answer }: { roundId: string; item: ReviewItem; answer: ReviewAnswer }) {
  const pins = pinNotes(answer), own = answer.pictures ?? [];
  return [...new Set([...own, ...pins.map((pin) => pin.picture)])].map((id) => <div key={id} className="relative w-fit max-w-full">
    {isOwnVideo(id) ? <Video src={pictureAddress(roundId, item.id, id)} label={`Video ${own.indexOf(id) + 1}`} className="max-h-64 max-w-full rounded-lg bg-muted" /> : <img src={pictureAddress(roundId, item.id, id)} alt={own.includes(id) ? `Screenshot ${own.indexOf(id) + 1}` : item.pictures.find((picture) => picture.id === id)?.label || "Picture"} className="max-h-64 max-w-full rounded-lg bg-muted" />}
    {pins.filter((pin) => pin.picture === id).map((pin) => <span key={pin.id} data-spot="" title={pin.comment} style={{ left: `${pin.x * 100}%`, top: `${pin.y * 100}%` }} className="absolute size-4 -translate-1/2 rounded-full border-2 border-background bg-primary shadow" />)}
  </div>);
}
