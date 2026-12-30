import { CheckIcon, Columns2Icon, MessageCirclePlusIcon, SquareIcon, XIcon, ZoomInIcon, ZoomOutIcon } from "lucide-react";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { Button } from "../../platform/ui/components/ui/button.js";
import { Dialog, DialogContent, DialogTitle } from "../../platform/ui/components/ui/dialog.js";
import { cn } from "../../platform/ui/lib/utils.js";
import { focusEditor, NoteEditor, pinNotes, withNote, withoutNote, type Change } from "./comments.js";
import { isVersion, type PinNote, type ReviewAnswer } from "./domain.js";
import { Key } from "./keys.js";
import { Pin, spotOf, usePhone } from "./pictures.js";
import { Video } from "./videos.js";
import { readingZoom, startWidth, zoomLimits, type Size } from "./zoom.js";

export type Shot = Readonly<{ id: string; label: string; src: string; video?: boolean; /** The number key that shows it, and whether it is picked. */ pick?: Readonly<{ number: number; option: string; on: boolean }> }>;

/** `real` shows each picture with its own pixels. A number is relative to the size that a picture starts with. */
type Zoom = number | "real";
/** This place of the picture belongs at this place of the window after the next change of its size. */
type Anchor = Readonly<{ pane: HTMLElement; share: { x: number; y: number }; at: { x: number; y: number } }>;

/**
 * Pictures over the whole window. One at a time they lie on the same spot, so going from one to the next shows what differs.
 * Side by side they scroll together. A phone has the controls at the bottom, and there Max also comments on a spot here.
 * `onClose` gets the picture that was on the screen, unless they were side by side or one was picked.
 */
export function PictureViewer({ title, shots, first, answer, editable, onChange, onBlur, onClose, onPick }: { title: string; shots: readonly Shot[]; first: string; answer: ReviewAnswer; editable: boolean; onChange: Change; onBlur: () => void; onClose: (seen?: string) => void; onPick: (option: string) => void }) {
  const popup = useRef<HTMLDivElement>(null), panes = useRef<HTMLDivElement>(null), picked = useRef(false), anchor = useRef<Anchor>(undefined);
  const phone = usePhone();
  const [at, setAt] = useState(() => Math.max(0, shots.findIndex((shot) => shot.id === first)));
  const [chosenBeside, setBeside] = useState<boolean>();
  const [zoom, setZoom] = useState<Zoom>(1);
  const [area, setArea] = useState<Size>();
  const [commenting, setCommenting] = useState(false);
  const [note, setNote] = useState<PinNote>();
  const [sizes, setSizes] = useState<Readonly<Record<string, Size>>>(() => Object.fromEntries(shots.flatMap((shot) => { const image = onPage(shot.src), video = [...document.querySelectorAll("video")].find((one) => one.dataset.src === shot.src && one.videoWidth > 0); return video ? [[shot.id, { width: video.videoWidth, height: video.videoHeight }]] : image ? [[shot.id, { width: image.naturalWidth, height: image.naturalHeight }]] : []; })));
  // Phone screenshots fit beside each other at their full height. Wide ones would shrink, so they start one at a time. On a phone nothing has room beside another one.
  const beside = shots.length > 1 && (chosenBeside ?? (!phone && shots.every((shot) => sizes[shot.id]) && shots.reduce((sum, shot) => sum + sizes[shot.id]!.width / sizes[shot.id]!.height, 0) < window.innerWidth / window.innerHeight));
  const shown = shots[at]!, full = zoom !== 1;

  function widthOf(shot: Shot, by: Zoom = zoom) {
    const size = sizes[shot.id];
    return size && area ? by === "real" ? size.width : startWidth(size, area) * by : undefined;
  }
  /** A video that goes out of sight would take the keys with it. */
  function keepKeys() { if (document.activeElement instanceof HTMLVideoElement) popup.current?.focus({ preventScroll: true }); }
  function switchBeside() { keepKeys(); setBeside(!beside); }
  function show(next: number) {
    const to = shots[(next + shots.length) % shots.length]!, before = widthOf(shown, 1), after = widthOf(to, 1);
    // The same zoom and place only help to compare pictures of about the same width.
    if (zoom !== "real" && before && after && Math.abs(before - after) > before * .05) { setZoom(1); popup.current?.querySelector("[data-pane]")?.scrollTo({ left: 0, top: 0, behavior: "instant" }); }
    keepKeys();
    setBeside(false);
    setNote(undefined);
    setAt(shots.indexOf(to));
  }
  function pick(shot: Shot | undefined) {
    if (!shot?.pick) return false;
    // The page goes on to the next question, so the focus must not go back to this one.
    picked.current = true;
    onClose();
    onPick(shot.pick.option);
    return true;
  }
  const close = () => onClose(beside ? undefined : shown.id);
  function press(event: KeyboardEvent) {
    if (event.ctrlKey || event.metaKey || event.altKey || (event.target instanceof HTMLElement && event.target.closest("[data-note-editor]"))) return;
    const key = event.key.toLowerCase(), onControl = event.target instanceof HTMLElement && event.target.matches("button, a, video");
    // With nothing to switch to, a video has these keys for itself.
    if (shots.length < 2 && key.startsWith("arrow")) return;
    if (key === "arrowleft" || key === "arrowright" || (key === "x" && !event.repeat)) show(at + (key === "arrowleft" ? -1 : 1));
    else if (event.repeat) return;
    else if (/^[1-9]$/.test(key)) { if (!shots[Number(key) - 1]) return; show(Number(key) - 1); }
    else if (key === "enter" && !onControl && !beside) { if (!pick(shown)) return; }
    else if (key === "z") setZoom(full ? 1 : "real");
    else if (key === "b" && shots.length > 1) switchBeside();
    else if (key === "v") close();
    else return;
    event.preventDefault();
  }
  /** Moves the other pictures to the same place. */
  function follow(moved: HTMLElement) {
    const share = (offset: number, size: number, view: number) => size > view ? offset / (size - view) : 0;
    const x = share(moved.scrollLeft, moved.scrollWidth, moved.clientWidth), y = share(moved.scrollTop, moved.scrollHeight, moved.clientHeight);
    for (const pane of panes.current?.children ?? []) if (pane !== moved) {
      const left = Math.round(x * (pane.scrollWidth - pane.clientWidth)), top = Math.round(y * (pane.scrollHeight - pane.clientHeight));
      if (Math.abs(pane.scrollLeft - left) > 1 || Math.abs(pane.scrollTop - top) > 1) pane.scrollTo({ left, top, behavior: "instant" });
    }
  }

  function zoomTo(next: number, place: Anchor) { anchor.current = place; setZoom(next); }
  useLayoutEffect(() => {
    const place = anchor.current, box = place && shownIn(place.pane)?.getBoundingClientRect();
    anchor.current = undefined;
    if (!place || !box) return;
    place.pane.scrollLeft += box.left + place.share.x * box.width - place.at.x;
    place.pane.scrollTop += box.top + place.share.y * box.height - place.at.y;
  }, [zoom]);

  /** The button of a phone does the same as a double tap in the middle of the screen. */
  function zoomIn() {
    const pane = popup.current?.querySelector<HTMLElement>("[data-pane]"), size = sizes[shown.id];
    if (!pane || !size || !area) return;
    const box = pane.getBoundingClientRect();
    zoomTo(full ? 1 : readingZoom(size, area), placeAt(pane, box.left + box.width / 2, box.top + box.height / 2));
  }

  const touch = (shot: Shot): Touch => {
    const size = sizes[shot.id], width = widthOf(shot), start = widthOf(shot, 1);
    if (!size || !area || !width || !start) return {};
    const [least, most] = zoomLimits(size, area);
    return {
      zoom: width / start,
      onZoom: (next, place) => zoomTo(Math.min(most, Math.max(least, next)), place),
      ...(commenting || shot.video ? {} : { onDoubleTap: (place) => zoomTo(Math.abs(width / start - 1) < .05 ? readingZoom(size, area) : 1, place) }),
      ...(shots.length > 1 && !beside && !note && !shot.video ? { onSwipe: (by) => show(at + by) } : {})
    };
  };

  const editor = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!note) return;
    focusEditor(editor.current?.querySelector<HTMLElement>("[data-note-editor]"), note);
    // The editor takes room from the picture, so its spot can be out of sight.
    popup.current?.querySelector(`[data-pin="${note.id}"]`)?.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
  }, [note?.id]);
  function closeNote() { setNote(undefined); setCommenting(false); onBlur(); popup.current?.focus({ preventScroll: true }); }

  const saved = pinNotes(answer), pins = (shot: Shot) => { const own = saved.filter((entry) => entry.picture === shot.id); return note?.picture === shot.id && !own.some((entry) => entry.id === note.id) ? [...own, note] : own; };
  const image = (shot: Shot, hidden = false, top = false) => {
    const width = widthOf(shot);
    const look = cn("rounded-sm max-sm:rounded-none", !width && (full ? "max-w-none" : "max-h-full max-w-full object-contain")), onSize = (size: Size) => setSizes((before) => ({ ...before, [shot.id]: size }));
    const picture = shot.video ? <Video src={shot.src} version={isVersion(shot.id)} label={shot.label || title} hidden={hidden} className={cn("block", look)} style={width ? { width, maxWidth: "none", height: "auto" } : undefined} onSize={onSize} />
      : <Picture src={shot.src} alt={shot.label || title} hidden={hidden} width={width} onSize={onSize} className={look} />;
    // A hidden one keeps its size, but it must not make the others scroll further than they are.
    return <div key={shot.id} data-shown={hidden ? undefined : ""} className={hidden ? "invisible absolute size-0 overflow-hidden" : cn("relative m-auto [grid-area:1/1]", top && "mt-0", !width && !full && "grid size-full place-items-center")}>
      {picture}
      {hidden || !width ? null : <>
        {commenting && editable && !shot.video ? <button type="button" className="absolute inset-0 cursor-crosshair" aria-label={`Comment on a spot of ${shot.label || title}`} onClick={(event) => setNote({ id: crypto.randomUUID(), comment: "", picture: shot.id, ...spotOf(event) })} /> : null}
        {pins(shot).map((entry, index) => <Pin key={entry.id} note={entry} number={index + 1} active={note?.id === entry.id} disabled={!editable || !phone} onOpen={() => setNote(entry)} />)}
      </>}
    </div>;
  };
  const pickButton = (shot: Shot, named = false) => shot.pick ? <Button type="button" size="sm" className={cn(named && "h-11 min-w-0 flex-1 text-sm")} variant={shot.pick.on || named ? "default" : "outline"} aria-pressed={shot.pick.on} aria-label={`Pick ${shot.label}`} onClick={() => pick(shot)}>
    {shot.pick.on ? <CheckIcon aria-hidden="true" /> : null}<span className="truncate">{shot.pick.on ? "Picked" : named ? `Pick ${shot.label}` : "Pick"}</span><Key className={shot.pick.on ? "bg-background/20 text-current" : undefined}>{beside ? shot.pick.number : "Enter"}</Key></Button> : null;
  const tab = "inline-flex items-center rounded-md px-3 text-sm text-muted-foreground hover:bg-accent aria-pressed:bg-accent aria-pressed:font-semibold aria-pressed:text-foreground";
  const tabs = (className: string) => shots.map((shot, index) => <button key={shot.id} type="button" aria-pressed={!beside && index === at} onClick={() => show(index)} className={cn(tab, className)}><Key className="mr-1.5">{index + 1}</Key><span className="truncate">{shot.label}</span></button>);
  const besideLabel = beside ? "One at a time" : "Side by side", zoomLabel = full ? "Fit" : "Real size";
  const besideIcon = beside ? <SquareIcon aria-hidden="true" /> : <Columns2Icon aria-hidden="true" />, zoomIcon = full ? <ZoomOutIcon aria-hidden="true" /> : <ZoomInIcon aria-hidden="true" />;
  const pane = { hold: Boolean(note), onArea: setArea };

  return <Dialog open onOpenChange={(open, { reason }) => { if (open) return; if (note && reason === "escape-key") closeNote(); else close(); }}>
    <DialogContent ref={popup} data-together="" initialFocus={popup} finalFocus={() => !picked.current} onKeyDown={press} showCloseButton={!phone}
      className={cn("max-h-none max-w-none gap-0 overflow-hidden p-0 sm:max-w-none", phone ? "top-0 left-0 h-dvh w-full translate-x-0 translate-y-0 grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)_auto] rounded-none ring-0" : "h-[calc(100dvh-1rem)] w-[calc(100vw-1rem)] grid-rows-[auto_minmax(0,1fr)]")}>
      {phone ? <header className="flex items-center gap-2 border-b pt-[env(safe-area-inset-top)] pl-4">
        <DialogTitle className="mr-auto min-w-0 truncate text-sm">{title}</DialogTitle>
        <Button type="button" variant="ghost" className="size-11 shrink-0" aria-label="Close" onClick={close}><XIcon aria-hidden="true" /></Button>
      </header> : <header className="flex min-h-16 flex-wrap items-center gap-x-3 gap-y-1 border-b py-2 pr-14 pl-4">
        <DialogTitle className="mr-auto min-w-0 truncate text-sm">{title}</DialogTitle>
        {shots.length > 1 && !beside ? <div role="group" aria-label="Version" className="flex items-center gap-1"><Key>←</Key>{tabs("min-h-9 max-w-48")}<Key>→</Key></div> : null}
        {beside ? null : pickButton(shown)}
        {shots.length > 1 ? <Button type="button" variant="ghost" size="sm" onClick={switchBeside}>{besideIcon}{besideLabel}<Key>B</Key></Button> : null}
        <Button type="button" variant="ghost" size="sm" onClick={() => setZoom(full ? 1 : "real")}>{zoomIcon}{zoomLabel}<Key>Z</Key></Button>
      </header>}
      {beside ? <div className="grid min-h-0 grid-cols-(--columns) grid-rows-[auto_minmax(0,1fr)] gap-x-3 overflow-x-auto bg-muted p-3 max-sm:gap-x-1 max-sm:p-1" style={{ "--columns": `repeat(${shots.length}, minmax(${phone ? "44vw" : "0"}, 1fr))` } as object}>
        {shots.map((shot) => <div key={shot.id} className="flex items-center justify-between gap-2 pb-2 text-sm font-semibold"><span className="min-w-0 truncate">{shot.label}</span>{pickButton(shot)}</div>)}
        <div ref={panes} className="contents">{shots.map((shot, index) => <Pane key={shot.id} {...pane} {...(index ? { onArea: undefined } : {})} touch={touch(shot)} onScroll={follow}>{image(shot, false, true)}</Pane>)}</div>
      </div>
        // All of them stay loaded on the same spot, so nothing flashes or moves between two versions.
        : <Pane {...pane} touch={touch(shown)} className="bg-muted p-3 max-sm:p-0">{shots.map((shot, index) => image(shot, index !== at))}</Pane>}
      {!phone ? null : note ? <div ref={editor} className="max-h-[60dvh] overflow-y-auto border-t pb-[env(safe-area-inset-bottom)]">
        <NoteEditor key={note.id} note={note} kind="image" about={shots.length > 1 ? `A spot on ${shown.label}` : "A spot on the picture"} onBlur={onBlur} onClose={closeNote} onRemove={() => { onChange(withoutNote(answer, note.id)); closeNote(); }}
          onChange={(next, delay) => { setNote(next as PinNote); onChange(withNote(answer, next), delay); }} />
      </div> : <footer className="flex flex-wrap items-center gap-1 border-t px-2 pt-1.5 pb-[max(.375rem,env(safe-area-inset-bottom))]">
        {shots.length > 1 ? <div role="group" aria-label="Version" className="flex min-w-0 flex-1 basis-72 gap-1 overflow-x-auto">{tabs("min-h-11 min-w-20 flex-1 justify-center")}</div> : null}
        <div className="flex min-w-0 flex-1 basis-72 items-center gap-1">
          {commenting && !shown.video ? <p role="status" className="min-w-0 flex-1 px-2 text-sm">Tap the spot you mean.</p> : null}
          {editable && !beside && !shown.video ? <Button type="button" variant="ghost" className={cn("h-11 px-3", commenting && "bg-accent")} aria-pressed={commenting} onClick={() => setCommenting(!commenting)}>{commenting ? "Cancel" : <><MessageCirclePlusIcon aria-hidden="true" />Comment</>}</Button> : null}
          {commenting && !shown.video ? null : <>
            {shots.length > 1 ? <Button type="button" variant="ghost" className="size-11 shrink-0" aria-label={besideLabel} onClick={switchBeside}>{besideIcon}</Button> : null}
            <Button type="button" variant="ghost" className="size-11 shrink-0" aria-label={full ? "Fit" : "Zoom in"} onClick={zoomIn}>{zoomIcon}</Button>
            {beside ? null : pickButton(shown, true)}
          </>}
        </div>
      </footer>}
    </DialogContent>
  </Dialog>;
}

const shownIn = (pane: HTMLElement) => pane.querySelector<HTMLElement>("[data-shown]");
/** The place of the picture that is at `x` and `y` of the window. */
function placeAt(pane: HTMLElement, x: number, y: number): Anchor {
  const box = shownIn(pane)!.getBoundingClientRect(), share = (value: number) => Math.min(1, Math.max(0, value));
  return { pane, share: { x: share((x - box.left) / box.width), y: share((y - box.top) / box.height) }, at: { x, y } };
}

type Touch = Readonly<{ zoom?: number; onZoom?: (zoom: number, place: Anchor) => void; onDoubleTap?: (place: Anchor) => void; onSwipe?: (by: -1 | 1) => void }>;
type Finger = Readonly<{ clientX: number; clientY: number }>;
/** A second tap this soon and this near makes a double tap. */
const DOUBLE_TAP_MS = 300, NEAR = 30;
/** A swipe is this far and this quick. */
const SWIPE = 50, SWIPE_MS = 600;

/**
 * Scrolls one picture. The browser does the scrolling, with its own momentum. Two fingers zoom around the place between them,
 * two taps zoom in and out, and a swipe goes to another version while the picture has no more to show on that side.
 */
function Pane({ children, className, hold, touch, onArea, onScroll }: { children: ReactNode; className?: string; /** Pictures keep their size while the editor takes room. */ hold: boolean; touch: Touch; onArea: ((area: Size) => void) | undefined; onScroll?: (pane: HTMLElement) => void }) {
  const pane = useRef<HTMLDivElement>(null);
  const measure = useEffectEvent(() => {
    const element = pane.current;
    if (!element || hold || !onArea) return;
    const { paddingLeft, paddingTop } = getComputedStyle(element);
    // The outer size, because a scroll bar must not change the size that made it appear.
    const width = element.offsetWidth - 2 * (parseFloat(paddingLeft) || 0), height = element.offsetHeight - 2 * (parseFloat(paddingTop) || 0);
    if (width > 0 && height > 0) onArea({ width, height });
  });
  useLayoutEffect(() => {
    measure();
    const observer = new ResizeObserver(() => measure());
    observer.observe(pane.current!);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => measure(), [hold]);

  const gesture = useRef<{ from: Finger; since: number; edge: boolean; pinch?: { gap: number; zoom: number; share: Anchor["share"] } } | undefined>(undefined), tap = useRef({ x: 0, y: 0, at: -DOUBLE_TAP_MS });
  const between = ([one, other]: readonly Finger[]) => ({ x: (one!.clientX + other!.clientX) / 2, y: (one!.clientY + other!.clientY) / 2, gap: Math.hypot(one!.clientX - other!.clientX, one!.clientY - other!.clientY) });
  const start = useEffectEvent((event: TouchEvent) => {
    const fingers = [...event.touches], element = pane.current!;
    if (fingers.length === 1) { gesture.current = { from: fingers[0]!, since: event.timeStamp, edge: element.scrollWidth <= element.clientWidth + 1 }; return; }
    if (fingers.length !== 2 || !touch.zoom) return;
    event.preventDefault();
    const { x, y, gap } = between(fingers);
    gesture.current = { from: fingers[0]!, since: 0, edge: false, pinch: { gap: Math.max(1, gap), zoom: touch.zoom, share: placeAt(pane.current!, x, y).share } };
  });
  const move = useEffectEvent((event: TouchEvent) => {
    const pinch = gesture.current?.pinch;
    if (!pinch) return;
    if (event.cancelable) event.preventDefault();
    if (event.touches.length !== 2) return;
    const { x, y, gap } = between([...event.touches]);
    touch.onZoom?.(pinch.zoom * gap / pinch.gap, { pane: pane.current!, share: pinch.share, at: { x, y } });
  });
  const end = useEffectEvent((event: TouchEvent) => {
    const now = gesture.current, finger = event.changedTouches[0];
    if (event.touches.length || !now || !finger) return;
    gesture.current = undefined;
    if (now.pinch) return;
    const x = finger.clientX - now.from.clientX, y = finger.clientY - now.from.clientY, took = event.timeStamp - now.since;
    if (now.edge && Math.abs(x) > SWIPE && Math.abs(x) > 2 * Math.abs(y) && took < SWIPE_MS) { touch.onSwipe?.(x < 0 ? 1 : -1); return; }
    if (Math.hypot(x, y) > 10 || took > DOUBLE_TAP_MS || (event.target instanceof Element && event.target.closest("button"))) return;
    const { x: beforeX, y: beforeY, at } = tap.current, twice = event.timeStamp - at < DOUBLE_TAP_MS && Math.hypot(finger.clientX - beforeX, finger.clientY - beforeY) < NEAR;
    tap.current = { x: finger.clientX, y: finger.clientY, at: twice ? -DOUBLE_TAP_MS : event.timeStamp };
    if (!twice || !touch.onDoubleTap) return;
    event.preventDefault();
    touch.onDoubleTap(placeAt(pane.current!, finger.clientX, finger.clientY));
  });
  useEffect(() => {
    const element = pane.current!, stop = new AbortController(), options = { passive: false, signal: stop.signal };
    element.addEventListener("touchstart", (event) => start(event), options);
    element.addEventListener("touchmove", (event) => move(event), options);
    element.addEventListener("touchend", (event) => end(event), options);
    element.addEventListener("touchcancel", () => { gesture.current = undefined; }, options);
    return () => stop.abort();
  }, []);

  return <div ref={pane} data-pane="" onScroll={(event) => onScroll?.(event.currentTarget)} className={cn("relative grid min-h-0 min-w-0 touch-pan-x touch-pan-y overflow-auto overscroll-contain", className)}>{children}</div>;
}

/** The same picture where the page already shows it. */
const onPage = (src: string) => [...document.images].find((image) => image.getAttribute("src") === src && image.complete && image.naturalWidth > 0);

/** The browser may not store these private pictures, so it loads them again. Until then this shows a copy of the one on the page. */
function Picture({ src, alt, hidden, width, className, onSize }: { src: string; alt: string; hidden: boolean; width: number | undefined; className: string; onSize: (size: Size) => void }) {
  const copy = useRef<HTMLCanvasElement>(null);
  const [loaded, setLoaded] = useState(false), [known] = useState(() => onPage(src));
  useLayoutEffect(() => {
    if (!copy.current || !known) return;
    copy.current.width = known.naturalWidth;
    copy.current.height = known.naturalHeight;
    copy.current.getContext("2d")?.drawImage(known, 0, 0);
  }, [known]);
  const waits = Boolean(known) && !loaded, style: CSSProperties | undefined = width ? { width, maxWidth: "none", height: "auto" } : undefined;
  return <>
    {waits ? <canvas ref={copy} aria-hidden="true" className={cn("block", className)} style={style} /> : null}
    <img src={src} alt={hidden ? "" : alt} aria-hidden={hidden || undefined} draggable={false} className={cn("block", className, waits && "absolute size-px opacity-0")} style={waits ? undefined : style}
      onLoad={(event) => { const { naturalWidth, naturalHeight } = event.currentTarget; setLoaded(true); if (naturalHeight) onSize({ width: naturalWidth, height: naturalHeight }); }} />
  </>;
}
