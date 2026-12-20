import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { AudioLines, Check, Loader2, Maximize2, Mic, MicOff, Minimize2, PhoneOff, Video, VideoOff, Volume1, Volume2, VolumeX } from "lucide-react";
import type { Call, CallPeer } from "./call.js";
import { audioContext, canSetMediaVolume, DUCK_LEVELS, type DuckSettings, type DuckWhen } from "./audio.js";
import { voicePath } from "./wave.js";

type Corner = "tl" | "tr" | "bl" | "br";
type Layout = { corner: Corner; width: number; minimized: boolean };
const LAYOUT_KEY = "watch-together:call-dock";
const MARGIN = 12;
/** Room left free at the bottom while the player's controls show. */
const CONTROLS_CLEARANCE = 112;
const MIN_WIDTH = 150;
const SPRING = "cubic-bezier(0.22, 1.25, 0.36, 1)";

function readLayout(): Layout {
  try {
    const saved = JSON.parse(window.localStorage.getItem(LAYOUT_KEY) ?? "null") as Partial<Layout> | null;
    if (saved && ["tl", "tr", "bl", "br"].includes(saved.corner ?? "") && typeof saved.width === "number") {
      return { corner: saved.corner!, width: saved.width, minimized: saved.minimized === true };
    }
  } catch { /* storage unavailable */ }
  return { corner: "br", width: 240, minimized: false };
}

const hue = (text: string) => [...text].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) % 360, 7);

/**
 * The video call as a floating window over the player, in the page and in full screen. Drag it
 * anywhere and it springs to the nearest corner; flick it to throw it. Resize it from the corner
 * that points into the picture, or shrink it to a pill.
 */
export function CallDock({ call, name, raised, callOnly, duck, onDuck }: { call: Call; name: string; raised: boolean; callOnly: boolean; duck: DuckSettings; onDuck(value: DuckSettings): void }) {
  const dock = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState<Layout>(() => (typeof window === "undefined" ? { corner: "br", width: 240, minimized: false } : readLayout()));
  const [area, setArea] = useState({ width: 0, height: 0 });
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [drag, setDrag] = useState<{ x: number; y: number } | null>(null);
  const [resizing, setResizing] = useState(false);
  const [voices, setVoices] = useVoiceVolumes();
  const gesture = useRef<{ startX: number; startY: number; originX: number; originY: number; lastX: number; lastY: number; lastAt: number; vx: number; vy: number; moved: boolean } | null>(null);

  useEffect(() => { try { window.localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout)); } catch { /* storage unavailable */ } }, [layout]);

  // Follows the player's size (it changes with full screen and theater) and the dock's own size.
  useLayoutEffect(() => {
    const element = dock.current;
    const parent = element?.parentElement;
    if (!element || !parent) return;
    const observer = new ResizeObserver(() => {
      setArea({ width: parent.clientWidth, height: parent.clientHeight });
      setSize({ width: element.offsetWidth, height: element.offsetHeight });
    });
    observer.observe(parent);
    observer.observe(element);
    return () => observer.disconnect();
  }, [call.joined]);

  if (!call.joined) return <CallInvite call={call} />;

  const maxWidth = Math.max(MIN_WIDTH, Math.min(area.width * 0.6, 640) || 640);
  const width = layout.minimized ? undefined : Math.min(Math.max(layout.width, MIN_WIDTH), maxWidth);
  const right = layout.corner === "tr" || layout.corner === "br";
  const bottom = layout.corner === "bl" || layout.corner === "br";
  const bottomGap = raised ? CONTROLS_CLEARANCE : MARGIN;
  const restX = right ? area.width - size.width - MARGIN : MARGIN;
  const restY = bottom ? area.height - size.height - bottomGap : MARGIN;
  const x = drag?.x ?? restX;
  const y = drag?.y ?? restY;

  const startDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (callOnly || event.button !== 0 || (event.target as HTMLElement).closest("button, input, [data-resize]")) return;
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    gesture.current = { startX: event.clientX, startY: event.clientY, originX: x, originY: y, lastX: event.clientX, lastY: event.clientY, lastAt: performance.now(), vx: 0, vy: 0, moved: false };
  };
  const moveDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const current = gesture.current;
    if (!current) return;
    const dx = event.clientX - current.startX;
    const dy = event.clientY - current.startY;
    if (!current.moved && Math.hypot(dx, dy) < 4) return;
    current.moved = true;
    const now = performance.now();
    const elapsed = Math.max(1, now - current.lastAt);
    current.vx = (event.clientX - current.lastX) / elapsed;
    current.vy = (event.clientY - current.lastY) / elapsed;
    current.lastX = event.clientX;
    current.lastY = event.clientY;
    current.lastAt = now;
    setDrag({
      x: Math.min(Math.max(current.originX + dx, 0), area.width - size.width),
      y: Math.min(Math.max(current.originY + dy, 0), area.height - size.height),
    });
  };
  const endDrag = () => {
    const current = gesture.current;
    gesture.current = null;
    if (!current?.moved || !drag) { setDrag(null); return; }
    // A flick carries on in its direction, so a quick throw lands in the far corner.
    const centerX = drag.x + size.width / 2 + current.vx * 220;
    const centerY = drag.y + size.height / 2 + current.vy * 220;
    const corner = `${centerY < area.height / 2 ? "t" : "b"}${centerX < area.width / 2 ? "l" : "r"}` as Corner;
    setLayout(previous => ({ ...previous, corner }));
    setDrag(null);
  };

  const startResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.stopPropagation();
    event.preventDefault();
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);
    const startX = event.clientX;
    const startWidth = width ?? layout.width;
    setResizing(true);
    const move = (moveEvent: PointerEvent) => {
      // The dock grows away from its corner, so the handle moves against it on the right side.
      const delta = (moveEvent.clientX - startX) * (right ? -1 : 1);
      setLayout(previous => ({ ...previous, width: Math.round(Math.min(Math.max(startWidth + delta, MIN_WIDTH), maxWidth)) }));
    };
    const up = () => {
      setResizing(false);
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
      target.removeEventListener("pointercancel", up);
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
    target.addEventListener("pointercancel", up);
  };

  const peers = call.peers;
  const volumeOf = (peer: CallPeer) => voices[peer.name] ?? 1;
  const columns = callOnly ? Math.ceil(Math.sqrt(peers.length || 1)) : peers.length > 2 ? 2 : 1;
  const settled = area.width > 0 && size.width > 0;

  return (
    <div
      ref={dock}
      role="region"
      aria-label="Video call"
      className={callOnly ? "watch-call-dock group/dock absolute inset-0 z-20" : `watch-call-dock group/dock absolute top-0 left-0 z-20 touch-none select-none ${drag ? "cursor-grabbing" : "cursor-grab"} ${settled ? "" : "opacity-0"}`}
      style={callOnly ? undefined : {
        width,
        transform: `translate3d(${x}px, ${y}px, 0) scale(${drag ? 1.03 : 1})`,
        transition: drag || resizing ? "box-shadow 200ms" : `transform 520ms ${SPRING}, width 320ms ease, box-shadow 200ms`,
      }}
      onPointerDown={startDrag}
      onPointerMove={moveDrag}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onClick={event => event.stopPropagation()}
      onDoubleClick={event => event.stopPropagation()}
    >
      {/* Voices play from here, so shrinking the window or hiding a camera never silences anyone. */}
      {call.peers.map(peer => (peer.stream ? <RemoteAudio key={peer.id} stream={peer.stream} volume={volumeOf(peer)} /> : null))}
      {!callOnly && layout.minimized ? (
        <MinimizedCall call={call} name={name} onExpand={() => setLayout(previous => ({ ...previous, minimized: false }))} />
      ) : (
        <div className={`watch-call-pop relative overflow-hidden ${callOnly ? "size-full pb-14" : ""} rounded-2xl bg-black/70 p-1.5 ring-1 ring-white/15 backdrop-blur-md transition-shadow ${drag ? "shadow-[0_24px_60px_-12px_rgba(0,0,0,0.85)]" : "shadow-[0_12px_36px_-12px_rgba(0,0,0,0.7)]"}`}>
          {peers.length ? (
            <div className={`grid gap-1.5 ${callOnly ? "size-full auto-rows-fr" : ""}`} style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
              {peers.map(peer => <PeerTile key={peer.id} peer={peer} fill={callOnly} voiceLevel={call.voiceLevel} speaking={call.speaking.has(peer.id)} selfOn={right ? "right" : "left"} onRetry={() => call.retry(peer.id)}
                volume={volumeOf(peer)} onVolume={value => setVoices(peer.name, value)} />)}
            </div>
          ) : (
            <SelfTile call={call} name={name} large fill={callOnly} />
          )}
          {peers.length ? (
            <div className={`absolute top-3 ${callOnly ? "w-[min(22%,16vh,150px)]" : "w-[30%]"} transition-[left,right] duration-300 ${right ? "right-3" : "left-3"}`}>
              <SelfTile call={call} name={name} />
            </div>
          ) : null}
          <CallToolbar call={call} duck={duck} onDuck={onDuck} onMinimize={callOnly ? undefined : () => setLayout(previous => ({ ...previous, minimized: true }))} />
          {!callOnly && <div
            data-resize
            aria-hidden="true"
            title="Drag to resize"
            onPointerDown={startResize}
            className={`absolute ${bottom ? "top-0" : "bottom-0"} ${right ? "left-0 cursor-nwse-resize" : "right-0 cursor-nesw-resize"} ${bottom && right ? "cursor-nwse-resize" : ""} ${bottom && !right ? "cursor-nesw-resize" : ""} size-6 opacity-0 transition-opacity group-hover/dock:opacity-100 [@media(hover:none)]:opacity-60`}
          >
            <span className={`absolute ${bottom ? "top-1.5" : "bottom-1.5"} ${right ? "left-1.5" : "right-1.5"} size-2.5 rounded-sm border-white/80 ${bottom ? "border-t-2" : "border-b-2"} ${right ? "border-l-2" : "border-r-2"}`} />
          </div>}
        </div>
      )}
    </div>
  );
}

function CallToolbar({ call, onMinimize, duck, onDuck }: { call: Call; onMinimize?: () => void; duck: DuckSettings; onDuck(value: DuckSettings): void }) {
  const button = "flex size-8 items-center justify-center rounded-full text-white transition hover:scale-110 active:scale-95 [&_svg]:size-4";
  const [menu, setMenu] = useState(false);
  return (
    <div className={`absolute inset-x-0 bottom-3 flex flex-col items-center gap-2 transition-all duration-200 ${!onMinimize || menu ? "pointer-events-auto opacity-100" : "pointer-events-none opacity-0 group-hover/dock:pointer-events-auto group-hover/dock:opacity-100 group-focus-within/dock:pointer-events-auto group-focus-within/dock:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100"}`}>
      {onMinimize && menu ? <DuckMenu duck={duck} onDuck={onDuck} onClose={() => setMenu(false)} /> : null}
      {call.hasMicrophone && (!call.audio || call.holding) ? (
        // While muted, holding this talks; letting go mutes again. On a keyboard, hold V.
        <button type="button"
          className={`pointer-events-auto flex items-center gap-1.5 rounded-full px-3.5 py-2 text-xs font-semibold shadow-lg ring-1 transition select-none [-webkit-touch-callout:none] touch-none ${call.holding ? "scale-105 bg-emerald-400 text-black ring-emerald-200" : "bg-black/70 text-white ring-white/20 hover:bg-black/80"}`}
          aria-label="Hold to talk" aria-pressed={call.holding}
          onPointerDown={event => { event.stopPropagation(); event.currentTarget.setPointerCapture(event.pointerId); call.holdToTalk(true); }}
          onPointerUp={() => call.holdToTalk(false)} onPointerCancel={() => call.holdToTalk(false)}
          onContextMenu={event => event.preventDefault()}>
          <Mic className="size-3.5" /> {call.holding ? "Talking…" : "Hold to talk"}
        </button>
      ) : null}
      <div className="flex items-center gap-1 rounded-full bg-black/60 p-1 ring-1 ring-white/10 backdrop-blur-md">
        <button type="button" className={`${button} ${call.audio ? "bg-white/15 hover:bg-white/25" : "bg-white text-black"}`} disabled={!call.hasMicrophone}
          aria-label={call.audio ? "Mute your microphone" : "Unmute your microphone"} aria-pressed={!call.audio} onClick={call.toggleAudio}>
          {call.audio ? <Mic /> : <MicOff className="text-black" />}
        </button>
        <button type="button" className={`${button} ${call.video ? "bg-white/15 hover:bg-white/25" : "bg-white text-black"}`} disabled={!call.hasCamera}
          aria-label={call.video ? "Turn your camera off" : "Turn your camera on"} aria-pressed={!call.video} onClick={call.toggleVideo}>
          {call.video ? <Video /> : <VideoOff className="text-black" />}
        </button>
        {onMinimize && <><button type="button" className={`${button} ${menu ? "bg-white text-black" : "bg-white/15 hover:bg-white/25"} relative`}
          aria-label="Movie volume while people talk" aria-expanded={menu} onClick={() => setMenu(open => !open)}>
          <AudioLines />
          {duck.when !== "off" ? <span className="absolute top-0.5 right-0.5 size-1.5 rounded-full bg-emerald-400" aria-hidden="true" /> : null}
        </button>
        <button type="button" className={`${button} bg-white/15 hover:bg-white/25`} aria-label="Shrink the call window" onClick={onMinimize}>
          <Minimize2 />
        </button></>}
        <button type="button" className={`${button} bg-red-500 hover:bg-red-600`} aria-label="Leave the call" onClick={call.leave}>
          <PhoneOff />
        </button>
      </div>
    </div>
  );
}

const DUCK_WHEN: { when: DuckWhen; label: string }[] = [
  { when: "others", label: "When others talk" },
  { when: "anyone", label: "When anyone talks, me too" },
  { when: "off", label: "Never" },
];

/** Whether the movie gets quieter while people talk, and by how much. Kept on this device. */
function DuckMenu({ duck, onDuck, onClose }: { duck: DuckSettings; onDuck(value: DuckSettings): void; onClose(): void }) {
  const option = "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs hover:bg-white/10";
  useEffect(() => {
    const escape = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [onClose]);
  return (
    <div role="group" aria-label="Movie volume while people talk" onPointerDown={event => event.stopPropagation()}
      className="watch-call-pop w-56 max-w-[calc(100%-1rem)] rounded-xl bg-black/85 p-1.5 text-white shadow-xl ring-1 ring-white/15 backdrop-blur-md">
      <p className="px-2 pt-1 pb-1.5 text-[11px] font-semibold text-white/70">Make the movie quieter</p>
      {DUCK_WHEN.map(choice => (
        <button key={choice.when} type="button" className={option} aria-pressed={duck.when === choice.when} onClick={() => onDuck({ ...duck, when: choice.when })}>
          <Check className={`size-3.5 shrink-0 ${duck.when === choice.when ? "" : "invisible"}`} /> {choice.label}
        </button>
      ))}
      <p className="px-2 pt-2 pb-1 text-[11px] font-semibold text-white/70">How much quieter</p>
      <div className="flex gap-1 px-1 pb-1">
        {DUCK_LEVELS.map(choice => (
          <button key={choice.level} type="button" disabled={duck.when === "off"} aria-pressed={duck.level === choice.level} onClick={() => onDuck({ ...duck, level: choice.level })}
            className={`flex-1 rounded-full px-2 py-1 text-[11px] disabled:opacity-40 ${duck.level === choice.level ? "bg-white text-black" : "bg-white/15 hover:bg-white/25"}`}>
            {choice.label}
          </button>
        ))}
      </div>
      {!canSetMediaVolume() ? <p className="px-2 pt-1 pb-1 text-[10px] leading-snug text-white/55">On this device only uploaded files get quieter; YouTube keeps its volume.</p> : null}
    </div>
  );
}

function MinimizedCall({ call, name, onExpand }: { call: Call; name: string; onExpand(): void }) {
  const people = [{ id: "me", name }, ...call.peers];
  const shown = people.slice(0, 4);
  const talking = people.filter(person => call.speaking.has(person.id)).map(person => (person.id === "me" ? "You" : person.name));
  return (
    <div className="watch-call-pop flex items-center gap-1.5 rounded-full bg-black/70 p-1.5 ring-1 ring-white/15 backdrop-blur-md shadow-lg"
      role="group" aria-label={`${people.length} in call${talking.length ? `, ${talking.join(" and ")} speaking` : ""}`}>
      <div className="flex -space-x-2">
        {shown.map(person => {
          const speaking = call.speaking.has(person.id);
          return (
            <span key={person.id} title={person.id === "me" ? "You" : person.name}
              className={`relative flex size-7 items-center justify-center rounded-full text-xs font-semibold text-white ring-2 transition-shadow ring-black/70 ${speaking ? "z-10" : ""}`}
              style={{ background: `hsl(${hue(person.name)} 55% 42%)` }}>
              {person.name.slice(0, 1).toUpperCase()}
              {speaking ? <VoiceBorder read={call.voiceLevel} id={person.id} radius="round" /> : null}
            </span>
          );
        })}
      </div>
      {people.length > shown.length ? <span className="text-[11px] font-medium text-white/80">+{people.length - shown.length}</span> : null}
      {!call.audio ? <MicOff className="size-3.5 text-red-400" aria-label="Your microphone is muted" /> : null}
      <button type="button" aria-label="Show the call window" onClick={onExpand}
        className="flex size-7 items-center justify-center rounded-full bg-white/15 text-white transition hover:scale-110 hover:bg-white/25 [&_svg]:size-3.5">
        <Maximize2 />
      </button>
    </div>
  );
}

/** Sample the existing voice meter without re-rendering the room on each audio update. */
function VoiceBorder({ read, id, radius }: { read: Call["voiceLevel"]; id: string; radius: number | "round" }) {
  const path = useRef<SVGPathElement>(null);
  const inset = radius === "round" ? -2.8 : 3.5;
  useLayoutEffect(() => {
    const line = path.current;
    const svg = line?.ownerSVGElement;
    if (!line || !svg) return;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let level = read(id);
    let frame = 0;
    let last = 0;
    const draw = (time: number) => {
      if (time - last >= 32 || !time) {
        last = time;
        level += (read(id) - level) * 0.4;
        line.setAttribute("d", voicePath(svg.clientWidth, svg.clientHeight, radius, motion.matches ? 0.65 : level));
      }
      if (!motion.matches) frame = requestAnimationFrame(draw);
    };
    const reset = () => { cancelAnimationFrame(frame); draw(0); };
    const observer = new ResizeObserver(reset);
    observer.observe(svg);
    motion.addEventListener("change", reset);
    reset();
    return () => {
      observer.disconnect();
      motion.removeEventListener("change", reset);
      cancelAnimationFrame(frame);
    };
  }, [read, id, radius]);
  const size = `calc(100% - ${2 * inset}px)`;
  return (
    <svg aria-hidden="true" className="pointer-events-none absolute overflow-visible" style={{ inset, width: size, height: size }}>
      <path ref={path} fill="none" stroke="#60efbd" strokeWidth={1.55} strokeLinejoin="round" />
    </svg>
  );
}

/** Pictures only; the sound comes from RemoteAudio. */
function StreamVideo({ stream, mirrored }: { stream: MediaStream; mirrored?: boolean }) {
  const element = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const video = element.current;
    if (!video) return;
    if (video.srcObject !== stream) video.srcObject = stream;
    void video.play().catch(() => {});
    return () => { video.srcObject = null; };
  }, [stream]);
  return <video ref={element} autoPlay playsInline muted className={`size-full object-cover ${mirrored ? "-scale-x-100" : ""}`} />;
}

/**
 * One caller's voice, at the volume this viewer chose for them. Where the browser ignores an
 * element's volume (iPhone and iPad), a quieter voice goes through the page's audio engine instead.
 */
function RemoteAudio({ stream, volume }: { stream: MediaStream; volume: number }) {
  const element = useRef<HTMLAudioElement>(null);
  const route = useRef<{ source: MediaStreamAudioSourceNode; gain: GainNode } | null>(null);
  useEffect(() => {
    const audio = element.current;
    if (!audio) return;
    audio.srcObject = stream;
    void audio.play().catch(() => {});
    return () => {
      audio.srcObject = null;
      route.current?.source.disconnect();
      route.current?.gain.disconnect();
      route.current = null;
    };
  }, [stream]);
  useEffect(() => {
    const audio = element.current;
    if (!audio) return;
    if (canSetMediaVolume()) { audio.volume = volume; return; }
    const context = audioContext();
    if (volume >= 1 && !route.current) return;
    if (!route.current && context && context.state === "running") {
      try {
        const source = context.createMediaStreamSource(stream);
        const gain = context.createGain();
        source.connect(gain).connect(context.destination);
        route.current = { source, gain };
      } catch { /* the browser keeps playing the voice as it is */ }
    }
    if (route.current) {
      route.current.gain.gain.value = volume;
      // The element stays attached, as browsers need, but silent: the voice plays through the gain.
      audio.muted = true;
    }
  }, [volume, stream]);
  return <audio ref={element} autoPlay />;
}

const VOICES_KEY = "watch-together:voice-volumes";

/** How loud each caller plays on this device, by name, so it stays the same next time. */
function useVoiceVolumes() {
  const [voices, setState] = useState<Record<string, number>>(() => {
    try {
      const saved = JSON.parse(window.localStorage.getItem(VOICES_KEY) ?? "{}") as Record<string, unknown>;
      return Object.fromEntries(Object.entries(saved).filter((entry): entry is [string, number] => typeof entry[1] === "number" && entry[1] >= 0 && entry[1] <= 1));
    } catch { return {}; }
  });
  const set = (name: string, value: number) => setState(previous => {
    const next = { ...previous, [name]: value };
    if (value === 1) delete next[name];
    try { window.localStorage.setItem(VOICES_KEY, JSON.stringify(next)); } catch { /* storage unavailable */ }
    return next;
  });
  return [voices, set] as const;
}

function Avatar({ name, speaking, small }: { name: string; speaking: boolean; small?: boolean }) {
  return (
    <div className="flex size-full items-center justify-center bg-zinc-900">
      <span className={`flex items-center justify-center rounded-full font-semibold text-white transition-transform duration-200 ${small ? "size-9 text-sm" : "size-14 text-xl"} ${speaking ? "scale-110" : ""}`}
        style={{ background: `hsl(${hue(name)} 55% 42%)`, boxShadow: speaking ? `0 0 0 6px hsl(${hue(name)} 70% 55% / 0.25)` : undefined }}>
        {name.slice(0, 1).toUpperCase()}
      </span>
    </div>
  );
}

/** What went wrong, and the one thing most likely to fix it. */
function failureText(peer: CallPeer) {
  if (peer.failure === "blocked-here") return "Your network blocks direct calls. Turn off a VPN or try mobile data.";
  if (peer.failure === "blocked-there") return `${peer.name}'s network can't be reached. A VPN on their side often causes this.`;
  if (peer.failure === "strict") return "Both networks block incoming calls. One of you on mobile data usually works.";
  return "Couldn't connect. A network between you may block direct calls.";
}

function PeerTile({ peer, fill, voiceLevel, speaking, selfOn, onRetry, volume, onVolume }: { peer: CallPeer; fill: boolean; voiceLevel: Call["voiceLevel"]; speaking: boolean; selfOn: "left" | "right"; onRetry(): void; volume: number; onVolume(value: number): void }) {
  const showsVideo = peer.state.video && peer.stream?.getVideoTracks().length;
  const [adjusting, setAdjusting] = useState(false);
  return (
    <div className={`watch-call-pop relative ${fill ? "min-h-0" : "aspect-[4/3]"} overflow-hidden rounded-xl bg-zinc-900`}>
      {peer.stream && showsVideo ? <StreamVideo stream={peer.stream} /> : null}
      {!showsVideo ? <div className="absolute inset-0"><Avatar name={peer.name} speaking={speaking} /></div> : null}
      {peer.status !== "connected" ? (
        // A failure explains itself beside the caller's own preview and above the call toolbar,
        // which touch screens always show.
        <div className={`absolute inset-0 flex flex-col items-center gap-1 bg-black/55 px-2 text-center text-[11px] text-white/85 ${peer.status === "failed" ? `justify-end pb-14 ${selfOn === "right" ? "pr-[34%]" : "pl-[34%]"}` : "justify-center"}`}>
          {peer.status === "failed" ? null : <Loader2 className="size-4 animate-spin" />}
          {peer.status === "failed" ? failureText(peer) : "Connecting…"}
          {peer.status === "failed" ? (
            <button type="button" className="mt-1 rounded-full bg-white/20 px-2.5 py-1 text-[11px] font-medium hover:bg-white/30"
              onClick={event => { event.stopPropagation(); onRetry(); }} onPointerDown={event => event.stopPropagation()}>
              Try again
            </button>
          ) : null}
        </div>
      ) : null}
      {peer.status === "connected" && peer.quality && peer.quality !== "good" ? (
        // Just a small signal icon; the explanation is in its tooltip, not over the picture.
        <span className={`absolute top-1.5 left-1.5 rounded-md bg-black/45 p-1 ${peer.quality === "poor" ? "text-red-300" : "text-amber-200"}`}
          title={peer.quality === "poor" ? "Weak connection: the picture is lowered to keep the call smooth" : "The picture is lowered a little to keep the call smooth"}
          role="img" aria-label={peer.quality === "poor" ? "Weak connection" : "Lower quality"}>
          <SignalBars quality={peer.quality} />
        </span>
      ) : null}
      {peer.status === "connected" ? (
        <div className={`absolute top-1.5 ${selfOn === "right" ? "left-1.5" : "right-1.5"} flex items-center gap-1 ${peer.quality && peer.quality !== "good" && selfOn === "right" ? "top-9" : ""}`}>
          {adjusting ? (
            <input type="range" min={0} max={1} step={0.05} value={volume} aria-label={`Volume of ${peer.name}`}
              className="h-5 w-20 accent-white" autoFocus onBlur={() => setAdjusting(false)}
              onChange={event => onVolume(Number(event.target.value))} onPointerDown={event => event.stopPropagation()} />
          ) : null}
          <button type="button" aria-label={`${peer.name}'s volume: ${Math.round(volume * 100)}%`} aria-expanded={adjusting} title={`${peer.name}'s volume`}
            className={`rounded-md bg-black/45 p-1 text-white/85 hover:bg-black/65 [&_svg]:size-3.5 ${volume < 1 ? "text-amber-200" : ""}`}
            onClick={event => { event.stopPropagation(); setAdjusting(open => !open); }}>
            {volume === 0 ? <VolumeX /> : volume < 1 ? <Volume1 /> : <Volume2 />}
          </button>
        </div>
      ) : null}
      {speaking ? <VoiceBorder read={voiceLevel} id={peer.id} radius={9} /> : null}
      <span className="absolute bottom-1.5 left-1.5 flex max-w-[calc(100%-0.75rem)] items-center gap-1 rounded-md bg-black/55 px-1.5 py-0.5 text-[11px] font-medium text-white backdrop-blur-sm">
        {!peer.state.audio ? <MicOff className="size-3 shrink-0 text-red-400" aria-label="Muted" /> : null}
        <span className="truncate">{peer.name}</span>
      </span>
    </div>
  );
}

function SignalBars({ quality }: { quality: "fair" | "poor" }) {
  const lit = quality === "fair" ? 2 : 1;
  return (
    <span className="flex items-end gap-px" aria-hidden="true">
      {[0, 1, 2].map(bar => <span key={bar} className={`w-0.5 rounded-sm ${bar < lit ? "bg-current" : "bg-white/25"}`} style={{ height: 4 + bar * 3 }} />)}
    </span>
  );
}

function SelfTile({ call, name, large, fill }: { fill?: boolean; call: Call; name: string; large?: boolean }) {
  const speaking = call.speaking.has("me");
  return (
    <div className={`watch-call-pop relative overflow-hidden bg-zinc-900 ring-2 transition-shadow duration-150 ${fill ? "size-full rounded-xl" : large ? "aspect-[4/3] rounded-xl" : "aspect-[3/4] rounded-lg shadow-lg"} ${speaking || large ? "ring-transparent" : "ring-white/20"}`}>
      {call.local && call.video ? <StreamVideo stream={call.local} mirrored /> : <Avatar name={name} speaking={speaking} small={!large} />}
      {large ? (
        <span className="watch-chat-line absolute inset-x-0 top-2 mx-auto w-fit rounded-full bg-black/55 px-2.5 py-1 text-[11px] text-white/90 backdrop-blur-sm">Waiting for others to join…</span>
      ) : null}
      {speaking ? <VoiceBorder read={call.voiceLevel} id="me" radius={large ? 9 : 5} /> : null}
      {!call.audio ? (
        <span className="absolute top-1 right-1 rounded-full bg-red-500 p-0.5 text-white"><MicOff className="size-2.5" aria-label="You are muted" /></span>
      ) : null}
    </div>
  );
}

const PROBLEMS = {
  blocked: "Camera and microphone are blocked. Allow them in your browser's address bar, then try again.",
  "no-device": "No camera or microphone was found.",
  unsupported: "This browser can't make video calls.",
  failed: "The camera or microphone could not start. Another app may be using it.",
} as const;

/** How long the "in a call · Join" hint and a camera problem stay over the video. */
const HINT_MS = 7000;

/**
 * Before joining: a short hint over the video when someone starts or joins the call. It leaves on
 * its own; the header and the player controls keep a lasting way in.
 */
function CallInvite({ call }: { call: Call }) {
  const count = call.others.length;
  const [shownFor, setShownFor] = useState(0);
  const [lastCount, setLastCount] = useState(count);
  if (count !== lastCount) {
    setLastCount(count);
    if (count > lastCount) setShownFor(count);
  }
  const visible = shownFor > 0 && shownFor === count;
  useEffect(() => {
    if (!visible) return;
    const timer = setTimeout(() => setShownFor(0), HINT_MS);
    return () => clearTimeout(timer);
  }, [visible, shownFor]);
  const problem = call.problem;
  const dismissProblem = call.dismissProblem;
  useEffect(() => {
    if (!problem) return;
    const timer = setTimeout(dismissProblem, HINT_MS + 3000);
    return () => clearTimeout(timer);
  }, [problem, dismissProblem]);
  if (call.problem) {
    return (
      <div role="alert" className="watch-call-pop absolute top-3 left-3 z-20 flex max-w-xs items-start gap-2 rounded-xl bg-black/80 p-3 text-xs text-white ring-1 ring-white/15 backdrop-blur-md"
        onClick={event => event.stopPropagation()}>
        <VideoOff className="mt-0.5 size-4 shrink-0 text-red-400" />
        <span className="flex-1">{PROBLEMS[call.problem]}</span>
        <button type="button" className="text-white/70 hover:text-white" aria-label="Dismiss" onClick={call.dismissProblem}>✕</button>
      </div>
    );
  }
  if (!count || !visible) return null;
  const names = call.others.map(other => other.name);
  const who = names.length === 1 ? names[0] : names.length === 2 ? `${names[0]} and ${names[1]}` : `${names[0]} and ${names.length - 1} others`;
  return (
    <button type="button" onClick={event => { event.stopPropagation(); void call.join(); }} disabled={call.joining}
      className="watch-call-pop absolute top-3 left-3 z-20 flex items-center gap-2 rounded-full bg-black/70 py-1.5 pr-3 pl-1.5 text-xs font-medium text-white ring-1 ring-white/15 backdrop-blur-md transition hover:scale-[1.03] hover:bg-black/80">
      <span className="flex size-6 items-center justify-center rounded-full bg-emerald-500 [&_svg]:size-3.5">{call.joining ? <Loader2 className="animate-spin" /> : <Video />}</span>
      {who} {names.length === 1 ? "is" : "are"} in a call · Join
    </button>
  );
}
