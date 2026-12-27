import { CheckIcon, Columns2Icon, SquareIcon, ZoomInIcon, ZoomOutIcon } from "lucide-react";
import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { Button } from "../../platform/ui/components/ui/button.js";
import { Dialog, DialogContent, DialogTitle } from "../../platform/ui/components/ui/dialog.js";
import { cn } from "../../platform/ui/lib/utils.js";
import { Key } from "./keys.js";

export type Shot = Readonly<{ id: string; label: string; src: string; /** The number key that shows it, and whether it is picked. */ pick?: Readonly<{ number: number; option: string; on: boolean }> }>;

/**
 * Pictures over the whole window. One at a time they lie on the same spot, so going from one to the next shows what differs.
 * Side by side they scroll together.
 */
export function PictureViewer({ title, shots, first, onClose, onPick }: { title: string; shots: readonly Shot[]; first: string; onClose: () => void; onPick: (option: string) => void }) {
  const popup = useRef<HTMLDivElement>(null), panes = useRef<HTMLDivElement>(null), picked = useRef(false);
  const [at, setAt] = useState(() => Math.max(0, shots.findIndex((shot) => shot.id === first)));
  const [chosenBeside, setBeside] = useState<boolean>();
  const [full, setFull] = useState(false);
  const [shapes, setShapes] = useState<Readonly<Record<string, number>>>(() => Object.fromEntries(shots.flatMap((shot) => { const image = onPage(shot.src); return image ? [[shot.id, image.naturalWidth / image.naturalHeight]] : []; })));
  // Phone screenshots fit beside each other at their full height. Wide ones would shrink, so they start one at a time.
  const beside = shots.length > 1 && (chosenBeside ?? (shots.every((shot) => shapes[shot.id]) && shots.reduce((sum, shot) => sum + shapes[shot.id]!, 0) < window.innerWidth / window.innerHeight));
  const shown = shots[at]!;

  function pick(shot: Shot | undefined) {
    if (!shot?.pick) return false;
    // The page goes on to the next question, so the focus must not go back to this one.
    picked.current = true;
    onClose();
    onPick(shot.pick.option);
    return true;
  }
  function press(event: KeyboardEvent) {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const key = event.key.toLowerCase(), onControl = event.target instanceof HTMLElement && event.target.matches("button, a");
    if (key === "arrowleft" || key === "arrowright" || (key === "x" && !event.repeat)) { setBeside(false); setAt((at + (key === "arrowleft" ? -1 : 1) + shots.length) % shots.length); }
    else if (event.repeat) return;
    else if (/^[1-9]$/.test(key)) { if (!shots[Number(key) - 1]) return; setBeside(false); setAt(Number(key) - 1); }
    else if (key === "enter" && !onControl && !beside) { if (!pick(shown)) return; }
    else if (key === "z") setFull(!full);
    else if (key === "b" && shots.length > 1) setBeside(!beside);
    else if (key === "v") onClose();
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
  const image = (shot: Shot, hidden = false, top = false) => <Picture key={shot.id} src={shot.src} alt={shot.label || title} hidden={hidden} onShape={(shape) => setShapes((before) => ({ ...before, [shot.id]: shape }))}
    className={cn("m-auto rounded-sm [grid-area:1/1]", top && "mt-0", full ? "max-w-none" : "max-h-full max-w-full object-contain", hidden && "invisible")} />;
  const pickButton = (shot: Shot) => shot.pick ? <Button type="button" size="sm" variant={shot.pick.on ? "default" : "outline"} aria-pressed={shot.pick.on} aria-label={`Pick ${shot.label}`} onClick={() => pick(shot)}>
    {shot.pick.on ? <CheckIcon aria-hidden="true" /> : null}{shot.pick.on ? "Picked" : "Pick"}<Key className={shot.pick.on ? "bg-background/20 text-current" : undefined}>{beside ? shot.pick.number : "Enter"}</Key></Button> : null;

  return <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
    <DialogContent ref={popup} initialFocus={popup} finalFocus={() => !picked.current} onKeyDown={press}
      className="h-[calc(100dvh-1rem)] max-h-none w-[calc(100vw-1rem)] max-w-none grid-rows-[auto_minmax(0,1fr)] gap-0 overflow-hidden p-0 sm:max-w-none">
      <header className="flex min-h-16 flex-wrap items-center gap-x-3 gap-y-1 border-b py-2 pr-14 pl-4">
        <DialogTitle className="mr-auto min-w-0 truncate text-sm">{title}</DialogTitle>
        {shots.length > 1 && !beside ? <div role="group" aria-label="Version" className="flex items-center gap-1"><Key>←</Key>
          {shots.map((shot, index) => <button key={shot.id} type="button" aria-pressed={index === at} onClick={() => setAt(index)} className="inline-flex min-h-9 max-w-48 items-center rounded-md px-3 text-sm text-muted-foreground hover:bg-accent aria-pressed:bg-accent aria-pressed:font-semibold aria-pressed:text-foreground"><Key className="mr-1.5">{index + 1}</Key><span className="truncate">{shot.label}</span></button>)}
          <Key>→</Key></div> : null}
        {beside ? null : pickButton(shown)}
        {shots.length > 1 ? <Button type="button" variant="ghost" size="sm" onClick={() => setBeside(!beside)}>{beside ? <SquareIcon aria-hidden="true" /> : <Columns2Icon aria-hidden="true" />}{beside ? "One at a time" : "Side by side"}<Key>B</Key></Button> : null}
        <Button type="button" variant="ghost" size="sm" onClick={() => setFull(!full)}>{full ? <ZoomOutIcon aria-hidden="true" /> : <ZoomInIcon aria-hidden="true" />}{full ? "Fit" : "Real size"}<Key>Z</Key></Button>
      </header>
      {beside ? <div className="grid min-h-0 grid-cols-(--columns) grid-rows-[auto_minmax(0,1fr)] gap-x-3 bg-muted p-3" style={{ "--columns": `repeat(${shots.length}, minmax(0, 1fr))` } as object}>
        {shots.map((shot) => <div key={shot.id} className="flex items-center justify-between gap-2 pb-2 text-sm font-semibold"><span className="min-w-0 truncate">{shot.label}</span>{pickButton(shot)}</div>)}
        <div ref={panes} className="contents">{shots.map((shot) => <div key={shot.id} onScroll={(event) => follow(event.currentTarget)} className="grid min-h-0 min-w-0 grid-rows-[minmax(0,1fr)] overflow-auto overscroll-contain data-full:grid-rows-none" data-full={full || undefined}>{image(shot, false, true)}</div>)}</div>
      </div>
        // All of them stay loaded on the same spot, so nothing flashes or moves between two versions.
        : <div className={cn("grid min-h-0 min-w-0 overflow-auto overscroll-contain bg-muted p-3", !full && "grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)]")}>{shots.map((shot, index) => image(shot, index !== at))}</div>}
    </DialogContent>
  </Dialog>;
}

/** The same picture where the page already shows it. */
const onPage = (src: string) => [...document.images].find((image) => image.getAttribute("src") === src && image.complete && image.naturalWidth > 0);

/** The browser may not store these private pictures, so it loads them again. Until then this shows a copy of the one on the page. */
function Picture({ src, alt, hidden, className, onShape }: { src: string; alt: string; hidden: boolean; className: string; onShape: (shape: number) => void }) {
  const copy = useRef<HTMLCanvasElement>(null);
  const [loaded, setLoaded] = useState(false), [known] = useState(() => onPage(src));
  useLayoutEffect(() => {
    if (!copy.current || !known) return;
    copy.current.width = known.naturalWidth;
    copy.current.height = known.naturalHeight;
    copy.current.getContext("2d")?.drawImage(known, 0, 0);
  }, [known]);
  const waits = Boolean(known) && !loaded;
  return <>
    {waits ? <canvas ref={copy} aria-hidden="true" className={className} /> : null}
    <img src={src} alt={hidden ? "" : alt} aria-hidden={hidden || undefined} className={cn(className, waits && "absolute size-px opacity-0")}
      onLoad={(event) => { const { naturalWidth, naturalHeight } = event.currentTarget; setLoaded(true); if (naturalHeight) onShape(naturalWidth / naturalHeight); }} />
  </>;
}
