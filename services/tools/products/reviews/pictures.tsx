import { ImagePlusIcon, XIcon } from "lucide-react";
import { useRef, useState, type MouseEvent, type ReactNode } from "react";
import { Button } from "../../platform/ui/components/ui/button.js";
import { cn } from "../../platform/ui/lib/utils.js";
import { Comment, NoteEditor, OldComment, pinNotes, withNote, withoutNote, type Annotated } from "./comments.js";
import { Key } from "./keys.js";
import { hasContent, type PinNote, type ReviewItem, type ReviewOption } from "./domain.js";

export const pictureAddress = (roundId: string, itemId: string, pictureId: string) => `/reviews/images/${roundId}/${itemId}/${pictureId}`;
export const PICTURE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];

/** A picture with numbered comments on spots. Tapping it puts a comment there. */
export function PictureReview({ title, src, id, answer, previous, replies, editable, onChange, onBlur }: Annotated & { src: string; id: string }) {
  const [active, setActive] = useState<PinNote>();
  const notes = pinNotes(answer).filter((note) => note.picture === id), before = pinNotes(previous?.answer).filter((note) => note.picture === id);
  const shown = active && !notes.some((note) => note.id === active.id) ? [...notes, active] : notes;
  const picture = <img src={src} alt={`Picture for ${title}`} loading="lazy" className="max-h-[32rem] max-w-full rounded-lg bg-muted" />;

  function place(event: MouseEvent<HTMLButtonElement>) {
    const box = event.currentTarget.getBoundingClientRect(), share = (value: number) => Math.min(1, Math.max(0, Math.round(value * 1000) / 1000));
    // A keyboard press has no position, so its comment starts in the middle.
    const spot = event.detail ? { x: share((event.clientX - box.left) / box.width), y: share((event.clientY - box.top) / box.height) } : { x: .5, y: .5 };
    setActive({ id: crypto.randomUUID(), comment: "", picture: id, ...spot });
  }
  function remove(note: string) { if (active?.id === note) setActive(undefined); onChange(withoutNote(answer, note)); }

  return <div className="grid gap-2">
    <div className="relative mx-auto w-fit max-w-full">
      {editable ? <button type="button" className="block cursor-crosshair" aria-label={`Comment on the picture for ${title}`} onClick={place}>{picture}</button> : picture}
      {shown.map((note, index) => <button key={note.id} type="button" disabled={!editable} aria-label={`Comment ${index + 1}`} onClick={() => setActive(note)} style={{ left: `${note.x * 100}%`, top: `${note.y * 100}%` }}
        className={cn("absolute flex size-7 -translate-1/2 items-center justify-center rounded-full border-2 border-background bg-primary text-xs font-semibold text-primary-foreground shadow", active?.id === note.id && "ring-2 ring-primary")}>{index + 1}</button>)}
    </div>
    <p className="flex flex-wrap justify-between gap-2 text-xs text-muted-foreground">{editable ? <span>Tap the picture to comment on that spot.</span> : null}<a href={src} target="_blank" rel="noreferrer" className="underline-offset-4 hover:underline">Open full size</a></p>
    {shown.map((note, index) => note.id === active?.id
      ? <NoteEditor key={note.id} note={active} kind="image" about={`Comment ${index + 1}`} onBlur={onBlur} onRemove={() => remove(note.id)} onClose={() => { setActive(undefined); onBlur(); }} onChange={(next, delay) => { setActive(next as PinNote); onChange(withNote(answer, next), delay); }} />
      : <div key={note.id} className="flex gap-2 text-sm"><span className="pt-3 tabular-nums text-muted-foreground">{index + 1}</span><div className="min-w-0 flex-1"><Comment note={note} reply={replies[note.id]} {...(editable ? { onOpen: () => setActive(note), onRemove: () => remove(note.id) } : {})} /></div></div>)}
    {before.map((note) => <OldComment key={note.id} note={note} round={previous!.round} reply={previous!.replies[note.id]} />)}
  </div>;
}

type Pictured = Omit<Annotated, "title"> & { roundId: string; item: ReviewItem };

/** Versions side by side. Max picks one, or takes each part from another version. */
export function Comparison({ roundId, item, onPick, ...answering }: Pictured & { onPick: (id: string) => void }) {
  const { answer, editable, onChange } = answering;
  function mix(part: string, option: string) {
    const { [part]: before, ...rest } = answer.versions ?? {};
    onChange({ ...answer, versions: before === option ? rest : { ...rest, [part]: option } });
  }
  return <div className="grid gap-4">
    <ul className={cn("grid gap-4 sm:grid-cols-2", item.options.length > 2 && item.options.length !== 4 && "lg:grid-cols-3")}>
      {item.options.map((option, index) => {
        const picture = item.pictures.find((entry) => entry.id === `option-${option.id}`);
        return <li key={option.id} className={cn("grid content-start gap-2 rounded-lg border p-3", answer.picks.includes(option.id) && "border-primary")}>
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">{option.label}{option.id === item.recommended ? <span className="ml-1.5 text-xs font-normal text-muted-foreground">Agent's pick</span> : null}</h3>
            {editable ? <Button type="button" size="sm" variant={answer.picks.includes(option.id) ? "default" : "outline"} aria-pressed={answer.picks.includes(option.id)} aria-label={`Pick ${option.label}`} onClick={() => onPick(option.id)}>{answer.picks.includes(option.id) ? "Picked" : "Pick"}<Key>{index + 1}</Key></Button> : null}
          </div>
          {picture ? <PictureReview {...answering} title={option.label} id={picture.id} src={pictureAddress(roundId, item.id, picture.id)} /> : null}
          {option.effect ? <p className="text-sm whitespace-pre-wrap">{option.effect}</p> : null}
        </li>;
      })}
    </ul>
    {item.parts && editable ? <section aria-label="Mix the versions" className="grid gap-2">
      <h3 className="text-sm font-semibold">Or mix them <span className="font-normal text-muted-foreground">(optional)</span></h3>
      {item.parts.map((part) => <PartRow key={part.id} part={part} options={item.options} picked={answer.versions?.[part.id]} onPick={(option) => mix(part.id, option)} />)}
    </section> : null}
  </div>;
}

function PartRow({ part, options, picked, onPick }: { part: ReviewOption; options: readonly ReviewOption[]; picked: string | undefined; onPick: (option: string) => void }) {
  return <div role="group" aria-label={`${part.label} from`} className="flex flex-wrap items-center gap-1.5">
    <span className="min-w-24 text-sm text-muted-foreground">{part.label} from</span>
    {options.map((option) => <button key={option.id} type="button" aria-pressed={picked === option.id} onClick={() => onPick(option.id)} className="min-h-9 rounded-full border px-3 text-sm hover:bg-accent aria-pressed:border-primary aria-pressed:bg-primary aria-pressed:text-primary-foreground">{option.label}</button>)}
  </div>;
}

/** What to know before a merge, a release or another step that is hard to undo. */
export function GoAhead({ roundId, item, ...answering }: Pictured) {
  const brief = item.brief!, shots = item.pictures.filter((picture) => picture.id === "before" || picture.id === "after");
  return <div className="grid gap-3 text-sm">
    <section aria-label="What changes"><h3 className="mb-1 font-semibold">What changes</h3><ul className="list-disc space-y-1 pl-5">{brief.changes.map((change, index) => <li key={index}>{change}</li>)}</ul></section>
    {shots.length ? <div className={cn("grid gap-3", shots.length > 1 && "sm:grid-cols-2")}>{shots.map((shot) => <figure key={shot.id} className="grid content-start gap-1"><figcaption className="text-xs font-medium text-muted-foreground">{shot.label}</figcaption>
      <PictureReview {...answering} title={shot.label} id={shot.id} src={pictureAddress(roundId, item.id, shot.id)} /></figure>)}</div> : null}
    <dl className="grid gap-3 sm:grid-cols-2">
      <div><dt className="font-semibold">What can go wrong</dt><dd className="mt-1 whitespace-pre-wrap">{brief.risk}</dd></div>
      <div><dt className="font-semibold">How to undo it</dt><dd className="mt-1 whitespace-pre-wrap">{brief.undo}</dd></div>
    </dl>
  </div>;
}

/** Screenshots Max adds to an answer. Each one takes comments on a spot, like the agent's pictures. */
export function OwnPictures({ roundId, item, uploading, onAdd, children, ...answering }: Pictured & { uploading: boolean; onAdd: (files: readonly File[]) => void; children?: ReactNode }) {
  const input = useRef<HTMLInputElement>(null);
  const { answer, editable, onChange } = answering, pictures = answer.pictures ?? [];
  function remove(id: string) {
    onChange({ ...answer, pictures: pictures.filter((picture) => picture !== id), notes: (answer.notes ?? []).filter((note) => !("picture" in note) || note.picture !== id) });
  }
  return <div className="grid gap-3">
    {pictures.map((id, index) => <figure key={id} className="grid gap-1.5 rounded-lg border p-3">
      <figcaption className="flex items-center justify-between text-xs font-medium text-muted-foreground">Your screenshot {pictures.length > 1 ? index + 1 : ""}
        {editable ? <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove screenshot ${index + 1}`} onClick={() => remove(id)}><XIcon aria-hidden="true" /></Button> : null}</figcaption>
      <PictureReview {...answering} title={`your screenshot ${index + 1}`} id={id} src={pictureAddress(roundId, item.id, id)} />
    </figure>)}
    {editable ? <div className="-mt-2 flex flex-wrap items-center gap-x-5 text-sm text-muted-foreground">
      {children}
      <input ref={input} type="file" accept={PICTURE_TYPES.join(",")} multiple className="sr-only" tabIndex={-1} aria-hidden="true" onChange={(event) => { onAdd([...event.currentTarget.files ?? []]); event.currentTarget.value = ""; }} />
      <button type="button" title="You can also paste one" className="flex min-h-11 items-center gap-1.5 hover:text-foreground disabled:opacity-50 sm:min-h-9" disabled={uploading} onClick={() => input.current?.click()}><ImagePlusIcon className="size-4" aria-hidden="true" />{uploading ? "Adding…" : "Add a screenshot"}</button>
    </div> : null}
  </div>;
}
