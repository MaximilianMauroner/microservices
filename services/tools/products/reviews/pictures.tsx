import { ImagePlusIcon, Maximize2Icon, XIcon } from "lucide-react";
import { useLayoutEffect, useRef, useState, useSyncExternalStore, type MouseEvent, type ReactNode } from "react";
import { Button } from "../../platform/ui/components/ui/button.js";
import { cn } from "../../platform/ui/lib/utils.js";
import { Comment, focusEditor, NoteEditor, OldComment, pinNotes, withNote, withoutNote, type Annotated } from "./comments.js";
import { Key } from "./keys.js";
import { isOwnVideo, isVersion, pairOf, type PinNote, type ReviewItem, type ReviewOption } from "./domain.js";
import { Video } from "./videos.js";
import { isLongPage } from "./zoom.js";

export const pictureAddress = (roundId: string, itemId: string, pictureId: string) => `/reviews/images/${roundId}/${itemId}/${pictureId}`;
export const PICTURE_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif", "video/mp4", "video/webm"];

/** A phone, upright or on its side. There is no room for a picture between everything else on the page. */
const PHONE = "(max-width: 639px), (pointer: coarse) and (max-height: 500px)";
const watchPhone = (changed: () => void) => { const query = window.matchMedia(PHONE); query.addEventListener("change", changed); return () => query.removeEventListener("change", changed); };
export const usePhone = () => useSyncExternalStore(watchPhone, () => window.matchMedia(PHONE).matches, () => false);

/** Where a click is on its picture. A keyboard press has no position, so its comment starts in the middle. */
export function spotOf(event: MouseEvent<HTMLElement>) {
  const box = event.currentTarget.getBoundingClientRect(), share = (value: number) => Math.min(1, Math.max(0, Math.round(value * 1000) / 1000));
  return event.detail ? { x: share((event.clientX - box.left) / box.width), y: share((event.clientY - box.top) / box.height) } : { x: .5, y: .5 };
}

/** The number of a comment on its spot. */
export function Pin({ note, number, active, disabled, onOpen }: { note: PinNote; number: number; active: boolean; disabled: boolean; onOpen: () => void }) {
  return <button type="button" data-pin={note.id} disabled={disabled} aria-label={`Comment ${number}`} onClick={onOpen} style={{ left: `${note.x * 100}%`, top: `${note.y * 100}%` }}
    className={cn("absolute flex size-7 -translate-1/2 items-center justify-center rounded-full border-2 border-background bg-primary text-xs font-semibold text-primary-foreground shadow max-sm:after:absolute max-sm:after:-inset-2", active && "ring-2 ring-primary")}>{number}</button>;
}

type PictureProps = Annotated & { src: string; id: string; /** The line below the picture is left out, because the page offers the same above it. */ bare?: boolean; eager?: boolean; large?: boolean; onView?: ((id: string) => void) | undefined; hint?: boolean };

/**
 * A picture with numbered comments on spots. Clicking it puts a comment there. With `onView` it opens large on this page.
 * On a phone a tap opens it large, and comments are made there. A long page shows only its top here.
 */
export function PictureReview({ video = false, ...props }: PictureProps & { video?: boolean | undefined }) {
  return video ? <VideoReview title={props.title} src={props.src} id={props.id} onView={props.onView} large={props.large ?? false} bare={props.bare ?? false} /> : <ImageReview {...props} />;
}

function ImageReview({ title, src, id, answer, previous, replies, editable, onChange, onBlur, onView, eager = false, large = false, hint = true, bare = false }: PictureProps) {
  const area = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState<PinNote>();
  const notes = pinNotes(answer).filter((note) => note.picture === id), before = pinNotes(previous?.answer).filter((note) => note.picture === id);
  const shown = active && !notes.some((note) => note.id === active.id) ? [...notes, active] : notes;
  const phone = usePhone(), opens = phone && onView ? () => onView(id) : undefined;
  const image = useRef<HTMLImageElement>(null), [long, setLong] = useState(false), cut = Boolean(opens) && long;
  const height = large ? "max-h-[var(--shot,70vh)]" : "max-h-[var(--shot,32rem)]";
  const look = () => { const { naturalWidth = 0, naturalHeight = 0 } = image.current ?? {}; if (naturalWidth) setLong(isLongPage({ width: naturalWidth, height: naturalHeight })); };
  // It can be there before this page listens to it.
  useLayoutEffect(look, []);
  const picture = <img ref={image} onLoad={look} src={src} alt={`Picture for ${title}`} loading={eager ? "eager" : "lazy"} className={cn("max-w-full rounded-lg bg-muted", !cut && height)} />;

  function place(event: MouseEvent<HTMLButtonElement>) {
    setActive({ id: crypto.randomUUID(), comment: "", picture: id, ...spotOf(event) });
  }
  function remove(note: string) { if (active?.id === note) setActive(undefined); onChange(withoutNote(answer, note)); }

  useLayoutEffect(() => {
    if (!active) return;
    const editor = area.current?.querySelector<HTMLElement>("[data-note-editor]");
    focusEditor(editor, active);
    editor?.scrollIntoView({ block: "nearest" });
  }, [active?.id]);
  function close() { setActive(undefined); onBlur(); area.current?.closest<HTMLElement>("[data-question]")?.focus({ preventScroll: true }); }

  return <div ref={area} className="grid gap-2">
    <div data-shot="" className={cn("relative mx-auto w-fit max-w-full", cut && cn("overflow-hidden rounded-lg", height))}>
      {opens ? <button type="button" className="block" aria-label={`View the picture for ${title} large`} onClick={opens}>{picture}</button>
        : editable ? <button type="button" className="block cursor-crosshair" aria-label={`Comment on the picture for ${title}`} title={bare ? "Click to comment on this spot" : undefined} onClick={place}>{picture}</button> : picture}
      {shown.map((note, index) => <Pin key={note.id} note={note} number={index + 1} active={active?.id === note.id} disabled={!editable} onOpen={() => setActive(note)} />)}
      {cut ? <span aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-0 flex justify-center bg-linear-to-t from-background to-transparent pt-12 pb-2"><span className="flex items-center gap-1.5 rounded-full border bg-background px-3 py-1.5 text-xs font-medium"><Maximize2Icon className="size-3.5" />See the whole page</span></span> : null}
    </div>
    {bare ? null : <p className="flex flex-wrap justify-between gap-2 text-xs text-muted-foreground">{editable && hint ? <span>{opens ? "Tap the picture to see it large and comment." : "Tap the picture to comment on that spot."}</span> : null}
      {onView ? <button type="button" className="-my-2 flex items-center gap-1.5 py-2 hover:text-foreground" onClick={() => onView(id)}><Maximize2Icon className="size-3.5" aria-hidden="true" />View large</button>
        : <a href={src} target="_blank" rel="noreferrer" className="underline-offset-4 hover:underline">Open full size</a>}</p>}
    {shown.map((note, index) => note.id === active?.id
      ? <NoteEditor key={note.id} note={active} kind="image" about={`Comment ${index + 1}`} onBlur={onBlur} onRemove={() => remove(note.id)} onClose={close} onChange={(next, delay) => { setActive(next as PinNote); onChange(withNote(answer, next), delay); }} />
      : <div key={note.id} className="flex gap-2 text-sm"><span className="pt-3 tabular-nums text-muted-foreground">{index + 1}</span><div className="min-w-0 flex-1"><Comment note={note} reply={replies[note.id]} {...(editable ? { onOpen: () => setActive(note), onRemove: () => remove(note.id) } : {})} /></div></div>)}
    {before.map((note) => <OldComment key={note.id} note={note} round={previous!.round} reply={previous!.replies[note.id]} />)}
  </div>;
}

type Pictured = Omit<Annotated, "title"> & { roundId: string; item: ReviewItem; onView?: (id: string) => void; /** Loads the pictures before they are on the screen, so that they do not move the page then. */ eager?: boolean; /** The version on the screen while Max switches between them on one spot. Without it they are side by side. */ at?: number | undefined; onSwitch?: (at: number | undefined) => void; /** One question fills the page, and numbers show a version. */ steps?: boolean; /** The question, on one line with the buttons for the versions. */ heading?: ReactNode; /** The answers of a comparison in a step, right below its pictures. They also show a version. */ answers?: ReactNode; /** The answer that Enter takes. */ marked?: string | undefined };

/** Goes from side by side to one version at a time on the same spot, and between those. */
function VersionSwitch({ labels, at, onSwitch, steps, numbered = false, recommended }: { labels: readonly string[]; steps: boolean | undefined; numbered?: boolean; recommended?: number; at: number | undefined; onSwitch: (at: number | undefined) => void }) {
  const tab = "inline-flex min-h-11 shrink-0 max-w-60 items-center rounded-md px-3 text-sm text-muted-foreground hover:bg-accent aria-pressed:bg-accent aria-pressed:font-semibold aria-pressed:text-foreground sm:min-h-8";
  return <div role="group" aria-label="Switch between versions" className={cn("flex items-center gap-1", steps ? "min-w-0 max-sm:-ml-3 max-sm:flex-1 max-sm:overflow-x-auto sm:flex-wrap" : "flex-wrap")}>
    {steps ? null : <button type="button" aria-pressed={at === undefined} onClick={() => onSwitch(undefined)} className={tab}>Side by side</button>}
    {steps && !numbered ? <Key>←</Key> : null}
    {labels.map((label, index) => <button key={index} type="button" aria-pressed={at === index} onClick={() => onSwitch(index)} className={tab}>{steps && numbered ? <Key className="mr-1.5">{index + 1}</Key> : null}<span className="truncate">{label}</span>{index === recommended ? <span className="ml-1.5 shrink-0 text-xs font-normal">Agent's pick</span> : null}</button>)}
    {steps && !numbered ? <Key>→</Key> : null}
    {steps ? <button type="button" aria-pressed={at === undefined} onClick={() => onSwitch(undefined)} className={tab}>Side by side<Key className="ml-1.5">B</Key></button> : <Key>X</Key>}
  </div>;
}

/** Everything above the pictures of a step in one line, so the height is left for them. */
function StepBar({ heading, children }: { heading: ReactNode; children?: ReactNode }) {
  return <div className="flex flex-wrap items-center gap-x-6 gap-y-2"><div className="min-w-0 flex-1 basis-72 max-sm:basis-full">{heading}</div>{children}</div>;
}

/** On a phone only the icon has room. */
const LargeButton = ({ label, onClick }: { label: string; onClick: () => void }) => <Button type="button" variant="outline" size="sm" className="max-sm:size-11" onClick={onClick}><Maximize2Icon aria-hidden="true" /><span className="max-sm:sr-only">{label}</span><Key>V</Key></Button>;

/** All versions keep their place in one cell, so nothing moves or loads between two of them. */
const stacked = (at: number | undefined, index: number) => at === undefined ? undefined : cn("[grid-area:1/1]", at !== index && "invisible");

/** Versions side by side. Max picks one, or takes each part from another version. */
export function Comparison({ roundId, item, onPick, ...answering }: Pictured & { onPick: (id: string) => void }) {
  const { answer, editable, onChange, at, onSwitch, steps, marked, heading, answers } = answering;
  function mix(part: string, option: string) {
    const { [part]: before, ...rest } = answer.versions ?? {};
    onChange({ ...answer, versions: before === option ? rest : { ...rest, [part]: option } });
  }
  const tools = item.pictures.some((picture) => picture.id.startsWith("option-")) ? <>
    {onSwitch ? <VersionSwitch labels={answers ? [] : item.options.map((option) => option.label)} at={at} onSwitch={onSwitch} steps={steps} numbered recommended={steps ? item.options.findIndex((option) => option.id === item.recommended) : -1} /> : null}
    {answering.onView ? <LargeButton label="Compare large" onClick={() => answering.onView!("")} /> : null}
  </> : null;
  return <div className={cn("grid", steps ? "gap-2" : "gap-4")}>
    {steps ? <StepBar heading={heading}>{tools}</StepBar> : tools ? <div className="flex flex-wrap items-center justify-between gap-2">{tools}</div> : null}
    <ul data-together="" className={cn("grid gap-4", at === undefined && "sm:grid-cols-2", at === undefined && item.options.length > 2 && item.options.length !== 4 && "lg:grid-cols-3")}>
      {item.options.map((option, index) => {
        const picture = item.pictures.find((entry) => entry.id === `option-${option.id}`);
        return <li key={option.id} className={cn("grid content-start gap-2 rounded-lg border p-3", stacked(at, index), answer.picks.includes(option.id) && "border-primary", steps && at !== undefined && "border-0 p-0", steps && at === undefined && marked === option.id && "border-foreground ring-1 ring-foreground")}>
          <div className={cn("flex items-center justify-between gap-2", steps && at !== undefined && "hidden")}>
            <h3 className="text-sm font-semibold">{option.label}{option.id === item.recommended ? <span className="ml-1.5 text-xs font-normal text-muted-foreground">Agent's pick</span> : null}</h3>
            {editable && !answers ? <Button type="button" size="sm" variant={answer.picks.includes(option.id) ? "default" : "outline"} aria-pressed={answer.picks.includes(option.id)} aria-label={`Pick ${option.label}`} onClick={() => onPick(option.id)}>{answer.picks.includes(option.id) ? "Picked" : "Pick"}<Key>{index + 1}</Key></Button> : null}
          </div>
          {picture ? <PictureReview {...answering} large={at !== undefined} hint={index === (at ?? 0)} bare={Boolean(steps)} title={option.label} video={picture.video} id={picture.id} src={pictureAddress(roundId, item.id, picture.id)} /> : null}
          {option.effect ? <p data-below="version" className={cn("text-sm whitespace-pre-wrap", answers && "sm:hidden")}>{option.effect}</p> : null}
        </li>;
      })}
    </ul>
    {answers}
    {item.parts && editable ? <section data-below="extra" aria-label="Mix the versions" className={cn("grid gap-2", steps && "gap-x-6 gap-y-1.5 lg:grid-cols-2")}>
      <h3 className="text-sm font-semibold lg:col-span-full">Or mix them <span className="font-normal text-muted-foreground">(optional)</span></h3>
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

/** A video beside the pictures. It has its own controls, so a click on it is not a comment. */
function VideoReview({ title, src, id, onView, large, bare }: { title: string; src: string; id: string; onView: ((id: string) => void) | undefined; large: boolean; bare: boolean }) {
  return <div className="grid gap-2">
    <div data-shot="" className="relative mx-auto w-fit max-w-full"><Video src={src} version={isVersion(id)} label={`Video for ${title}`} className={cn("max-w-full rounded-lg bg-muted", large ? "max-h-[var(--shot,70vh)]" : "max-h-[var(--shot,32rem)]")} /></div>
    {bare || !onView ? null : <p className="flex justify-end text-xs text-muted-foreground"><button type="button" className="-my-2 flex items-center gap-1.5 py-2 hover:text-foreground" onClick={() => onView(id)}><Maximize2Icon className="size-3.5" aria-hidden="true" />View large</button></p>}
  </div>;
}

/** The buttons that go between before and after, and the one for the large view. */
function PairTools({ item, at, onSwitch, onView, steps }: Pictured) {
  const shots = pairOf(item);
  return <>
    {shots.length > 1 && onSwitch ? <VersionSwitch labels={shots.map((shot) => shot.label)} at={at} onSwitch={onSwitch} steps={steps} /> : null}
    {onView ? <LargeButton label={shots.length > 1 ? "Compare large" : "View large"} onClick={() => onView("")} /> : null}
  </>;
}

function PairPictures({ roundId, item, ...answering }: Pictured) {
  const { at, steps } = answering, shots = pairOf(item);
  return <div data-together="" className={cn("grid gap-3", shots.length > 1 && at === undefined && "sm:grid-cols-2")}>{shots.map((shot, index) => <figure key={shot.id} className={cn("grid content-start gap-1", stacked(at, index))}><figcaption className={cn("text-xs font-medium text-muted-foreground", steps && at !== undefined && "sr-only")}>{shot.label}</figcaption>
    <PictureReview {...answering} large={at !== undefined} hint={index === (at ?? 0)} bare={Boolean(steps)} title={shot.label} video={shot.video} id={shot.id} src={pictureAddress(roundId, item.id, shot.id)} /></figure>)}</div>;
}

/** What a change looked like before and after it, on the same spot or side by side. */
export function BeforeAfter(props: Pictured) {
  const { steps, heading } = props, tools = <PairTools {...props} />;
  return <div className={cn("grid", steps ? "gap-2" : "gap-4")}>
    {steps ? <StepBar heading={heading}>{tools}</StepBar> : <div className="flex flex-wrap items-center justify-between gap-2">{tools}</div>}
    <PairPictures {...props} />
  </div>;
}

/** What to know before a merge, a release or another step that is hard to undo. */
export function GoAhead(props: Pictured) {
  const { item, steps, heading } = props, brief = item.brief!, pictured = pairOf(item).length > 0, wide = steps && pictured;
  const changes = <section aria-label="What changes"><h3 className="mb-1 font-semibold">What changes</h3><ul className="list-disc space-y-1 pl-5">{brief.changes.map((change, index) => <li key={index}>{change}</li>)}</ul></section>;
  const risks = <dl className={cn("grid gap-3", !wide && "sm:grid-cols-2")}>
    <div><dt className="font-semibold">What can go wrong</dt><dd className="mt-1 whitespace-pre-wrap">{brief.risk}</dd></div>
    <div><dt className="font-semibold">How to undo it</dt><dd className="mt-1 whitespace-pre-wrap">{brief.undo}</dd></div>
  </dl>;
  // With pictures there is room for the words beside them, so all of it is on the screen with the answers.
  if (wide) return <div className="grid gap-2 text-sm">
    <StepBar heading={heading}><PairTools {...props} /></StepBar>
    <div className="grid gap-x-6 gap-y-4 lg:grid-cols-[minmax(0,1fr)_18rem]"><div className="grid min-w-0 content-start gap-3"><PairPictures {...props} /></div><div className="grid content-start gap-4">{changes}{risks}</div></div>
  </div>;
  return <div className="grid gap-3 text-sm">{heading}{changes}{pictured ? <BeforeAfter {...props} /> : null}{risks}</div>;
}

/** Screenshots and videos Max adds to an answer. Each one takes comments on a spot, like the agent's pictures. */
export function OwnPictures({ roundId, item, uploading, onAdd, children, ...answering }: Pictured & { uploading: boolean; onAdd: (files: readonly File[]) => void; children?: ReactNode }) {
  const input = useRef<HTMLInputElement>(null);
  const { answer, editable, onChange } = answering, pictures = answer.pictures ?? [];
  function remove(id: string) {
    onChange({ ...answer, pictures: pictures.filter((picture) => picture !== id), notes: (answer.notes ?? []).filter((note) => !("picture" in note) || note.picture !== id) });
  }
  return <div className="grid gap-3">
    {pictures.map((id, index) => <figure key={id} className="grid gap-1.5 rounded-lg border p-3">
      <figcaption className="flex items-center justify-between text-xs font-medium text-muted-foreground">Your {isOwnVideo(id) ? "video" : "screenshot"} {pictures.length > 1 ? index + 1 : ""}
        {editable ? <Button type="button" variant="ghost" size="icon-sm" aria-label={`Remove ${isOwnVideo(id) ? "video" : "screenshot"} ${index + 1}`} onClick={() => remove(id)}><XIcon aria-hidden="true" /></Button> : null}</figcaption>
      <PictureReview {...answering} title={`your ${isOwnVideo(id) ? "video" : "screenshot"} ${index + 1}`} video={isOwnVideo(id)} id={id} src={pictureAddress(roundId, item.id, id)} />
    </figure>)}
    {editable ? <div className="-mt-2 flex flex-wrap items-center gap-x-5 text-sm text-muted-foreground">
      {children}
      <input ref={input} type="file" accept={PICTURE_TYPES.join(",")} multiple className="sr-only" tabIndex={-1} aria-hidden="true" onChange={(event) => { onAdd([...event.currentTarget.files ?? []]); event.currentTarget.value = ""; }} />
      <button type="button" title="You can also paste one" className="flex min-h-11 items-center gap-1.5 hover:text-foreground disabled:opacity-50 sm:min-h-9" disabled={uploading} onClick={() => input.current?.click()}><ImagePlusIcon className="size-4" aria-hidden="true" />{uploading ? "Adding…" : "Add a screenshot or video"}</button>
    </div> : null}
  </div>;
}
