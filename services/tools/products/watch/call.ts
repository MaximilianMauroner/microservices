import { useCallback, useEffect, useRef, useState } from "react";
import { request, type CallState, type Viewer } from "./client.js";
import { audioContext, unlockAudio } from "./audio.js";

/**
 * A small video call between the room's viewers. Video and audio flow directly between browsers
 * (WebRTC); the room's server only passes the setup messages. Every pair of callers holds one
 * connection, which suits a handful of friends. Public STUN lets browsers find their own address.
 * When the server has a TURN relay configured, its logins come with the room's ICE servers; the
 * browser still prefers a direct path and only relays when the networks allow nothing else.
 */
const FALLBACK_ICE_SERVERS: RTCIceServer[] = [{ urls: ["stun:stun.cloudflare.com:3478", "stun:stun.l.google.com:19302"] }];
const ICE_TIMEOUT_MS = 5000;
/** Refreshes ICE servers well within the 2-hour relay credential lifetime. */
export const ICE_REFRESH_MS = 45 * 60 * 1000;
const ICE_RETRY_BASE_MS = 15_000;
const ICE_RETRY_MAX_MS = 5 * 60 * 1000;
const SPEAKING_LEVEL = 0.045;
const SPEAKING_HOLD_MS = 450;
/**
 * Every caller sends a separate copy of their camera to each other caller, so the upload is split.
 * The browser already lowers quality on a poor connection; these caps keep a bigger call from
 * overrunning a home upload in the first place.
 */
const VIDEO_BITRATE_BY_CALLERS = [900_000, 900_000, 600_000, 420_000, 320_000];
const QUALITY_CHECK_MS = 3000;
const CAMERA: MediaTrackConstraints = { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: "user" };
const MAX_ICE_RESTARTS = 3;
/**
 * When a side offers no routes at all (often a VPN), the browser never reports a failure and would
 * show "Connecting…" forever. After this long without a route the call explains why and keeps trying.
 */
const CONNECT_TIMEOUT_MS = 20_000;
const DISCONNECTED_RESTART_MS = 5000;
/** A caller missing from presence keeps a working connection this long, in case their tab was only asleep. */
const ABSENT_GRACE_MS = 20_000;

export type CallPeer = {
  id: string;
  name: string;
  stream: MediaStream | null;
  /** `connecting` until media flows, `failed` when no route between the two browsers was found. */
  status: "connecting" | "connected" | "failed";
  state: CallState;
  /** How well the connection carries the call, judged from loss and delay; null until measured. */
  quality: CallQuality | null;
  /** Why no route was found, when `status` is `failed`. */
  failure: CallFailure | null;
};

/**
 * Why two browsers found no direct route, judged from the network routes (ICE candidates) each side
 * offered. `blocked-here`: this network let no route out (often a VPN or a firewall that blocks UDP).
 * `blocked-there`: the other side sent no routes at all. `strict`: both reached the internet, but
 * both routers only accept connections they started themselves, so a direct call cannot meet.
 */
export type CallFailure = "blocked-here" | "blocked-there" | "strict";

/** Reads the route type and address from one ICE candidate line. */
function candidateKind(line: string): { type: string; publicIpv6: boolean } | null {
  const match = / ([^ ]+) \d+ typ ([a-z]+)/.exec(line);
  if (!match) return null;
  const address = match[1] ?? "";
  // A global IPv6 address is reachable without NAT, which often connects where IPv4 cannot.
  const publicIpv6 = address.includes(":") && !/^(fe80|fc|fd|::1)/i.test(address);
  return { type: match[2] ?? "", publicIpv6 };
}

/** Explains a failed connection from the candidate lines each side offered. */
export function diagnoseFailure(local: readonly string[], remote: readonly string[]): CallFailure {
  const kinds = (lines: readonly string[]) => lines.map(candidateKind).filter((kind): kind is NonNullable<typeof kind> => kind !== null);
  const reachable = (lines: readonly string[]) => kinds(lines).some(kind => kind.type === "srflx" || kind.type === "relay" || kind.publicIpv6);
  if (!kinds(remote).length) return "blocked-there";
  if (!reachable(local)) return "blocked-here";
  return "strict";
}

export type CallQuality = "good" | "fair" | "poor";

export type CallProblem = "blocked" | "no-device" | "unsupported" | "failed";

type Link = {
  pc: RTCPeerConnection;
  polite: boolean;
  makingOffer: boolean;
  ignoreOffer: boolean;
  pendingCandidates: RTCIceCandidateInit[];
  restarts: number;
  /** The route lines each side offered in the current attempt, to explain a failure. */
  localCandidates: string[];
  remoteCandidates: string[];
  disconnectTimer?: ReturnType<typeof setTimeout>;
  connectTimer?: ReturnType<typeof setTimeout>;
  /** Starts the wait for a route again, after a restart. */
  arm?: () => void;
  /** Messages to one peer go out one after another, so an answer never overtakes its offer. */
  outbox: Promise<unknown>;
};

type Signal = { description?: RTCSessionDescriptionInit; candidate?: RTCIceCandidateInit; bye?: true };

/** The first 16 hex characters of SHA-256, matching the public viewer id the server shows. */
async function publicId(sessionId: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(sessionId));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("").slice(0, 16);
}

/** Updates active peer connections with freshly fetched ICE servers so long calls keep valid relay access. */
export function applyIceServers(connections: Iterable<Pick<RTCPeerConnection, "connectionState" | "setConfiguration">>, servers: RTCIceServer[]): void {
  for (const pc of connections) {
    if (pc.connectionState === "closed") continue;
    try { pc.setConfiguration?.({ iceServers: servers }); } catch { /* ignore closed or unsupported connections */ }
  }
}

/** Sends a camera that was turned on during a call, without setting the connection up again where it already carries video. */
export function sendCamera(pc: RTCPeerConnection, track: MediaStreamTrack, stream: MediaStream) {
  const transceiver = pc.getTransceivers().find(entry => entry.receiver.track.kind === "video" && entry.sender.track === null);
  if (!transceiver) { pc.addTrack(track, stream); return; }
  void transceiver.sender.replaceTrack(track).catch(() => {});
  // Someone who joined while the camera was off only agreed to send video here. This asks them to receive it too.
  if (transceiver.direction === "recvonly" || transceiver.direction === "inactive") {
    transceiver.sender.setStreams?.(stream);
    transceiver.direction = "sendrecv";
  }
}

export function useCall(token: string, sessionId: string, viewers: Viewer[]) {
  const [joined, setJoined] = useState(false);
  const [joining, setJoining] = useState(false);
  const [local, setLocal] = useState<MediaStream | null>(null);
  const [audio, setAudio] = useState(true);
  const [video, setVideo] = useState(true);
  /** Whether a camera was found on joining; it stays true while the camera is switched off. */
  const [hasCamera, setHasCamera] = useState(false);
  const [problem, setProblem] = useState<CallProblem | null>(null);
  const [myId, setMyId] = useState<string | null>(null);
  const [streams, setStreams] = useState<ReadonlyMap<string, MediaStream>>(new Map());
  const [statuses, setStatuses] = useState<ReadonlyMap<string, CallPeer["status"]>>(new Map());
  const [speaking, setSpeaking] = useState<ReadonlySet<string>>(new Set());
  const [qualities, setQualities] = useState<ReadonlyMap<string, CallQuality>>(new Map());
  const [failures, setFailures] = useState<ReadonlyMap<string, CallFailure>>(new Map());
  const links = useRef(new Map<string, Link>());
  const localRef = useRef<MediaStream | null>(null);
  const iceServers = useRef<RTCIceServer[]>(FALLBACK_ICE_SERVERS);
  const iceFetchedAt = useRef(0);
  const iceNeedsRefresh = useRef(false);
  const iceRetryCount = useRef(0);
  const iceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const icePending = useRef<Promise<void> | null>(null);
  const iceController = useRef<AbortController | null>(null);
  const callEpoch = useRef(0);
  const joinedRef = useRef(false);
  const path = `/${encodeURIComponent(token)}`;

  const cancelIce = useCallback(() => {
    callEpoch.current += 1;
    if (iceTimer.current) { clearTimeout(iceTimer.current); iceTimer.current = null; }
    iceController.current?.abort();
    iceController.current = null;
    icePending.current = null;
    iceServers.current = FALLBACK_ICE_SERVERS;
    iceFetchedAt.current = 0;
    iceNeedsRefresh.current = false;
    iceRetryCount.current = 0;
  }, []);

  const scheduleIce = useCallback((run: () => void) => {
    if (iceTimer.current) { clearTimeout(iceTimer.current); iceTimer.current = null; }
    if (!joinedRef.current) return;
    const delay = iceNeedsRefresh.current
      ? Math.min(ICE_RETRY_MAX_MS, ICE_RETRY_BASE_MS * 2 ** iceRetryCount.current)
      : ICE_REFRESH_MS;
    if (iceNeedsRefresh.current) iceRetryCount.current += 1;
    iceTimer.current = setTimeout(() => {
      iceTimer.current = null;
      run();
    }, delay);
  }, []);

  const loadIce = useCallback((): Promise<void> => {
    if (icePending.current) return icePending.current;
    const epoch = callEpoch.current;
    const controller = new AbortController();
    iceController.current = controller;
    const promise = (async () => {
      try {
        const found = await request<{ iceServers: RTCIceServer[]; relayUnavailable?: boolean }>(`${path}/ice`, {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(ICE_TIMEOUT_MS)]),
        });
        if (controller.signal.aborted || epoch !== callEpoch.current) return;
        const valid = Array.isArray(found.iceServers) && found.iceServers.length > 0;
        if (found.relayUnavailable) {
          iceNeedsRefresh.current = true;
          if (valid && iceFetchedAt.current === 0) iceServers.current = found.iceServers;
          return;
        }
        if (valid) {
          iceServers.current = found.iceServers;
          iceFetchedAt.current = Date.now();
          iceNeedsRefresh.current = false;
          iceRetryCount.current = 0;
          applyIceServers(Array.from(links.current.values(), link => link.pc), found.iceServers);
        }
      } catch {
        if (controller.signal.aborted || epoch !== callEpoch.current) return;
        iceNeedsRefresh.current = true;
      } finally {
        if (iceController.current === controller) {
          icePending.current = null;
          iceController.current = null;
        }
        if (joinedRef.current && !controller.signal.aborted && epoch === callEpoch.current) {
          scheduleIce(() => { void loadIce(); });
        }
      }
    })();
    icePending.current = promise;
    return promise;
  }, [path, scheduleIce]);

  useEffect(() => { void publicId(sessionId).then(setMyId); }, [sessionId]);

  const send = useCallback((to: string, message: Signal) => {
    const link = links.current.get(to);
    // A message lost to a deploy or a brief outage is sent again, a few times, before giving up.
    const deliver = async () => {
      for (let attempt = 0; attempt < 4; attempt++) {
        try { await request(`${path}/signal`, { method: "POST", body: JSON.stringify({ sessionId, to, body: JSON.stringify(message) }) }); return; } catch {
          await new Promise(resolve => setTimeout(resolve, 500 * 2 ** attempt));
        }
      }
    };
    if (!link) { void deliver(); return; }
    link.outbox = link.outbox.then(deliver);
  }, [path, sessionId]);

  const drop = useCallback((id: string) => {
    const link = links.current.get(id);
    if (!link) return;
    links.current.delete(id);
    clearTimeout(link.disconnectTimer);
    clearTimeout(link.connectTimer);
    link.pc.close();
    setStreams(previous => { const next = new Map(previous); next.delete(id); return next; });
    setStatuses(previous => { const next = new Map(previous); next.delete(id); return next; });
    setQualities(previous => { const next = new Map(previous); next.delete(id); return next; });
    setFailures(previous => { const next = new Map(previous); next.delete(id); return next; });
  }, []);

  /** Opens the connection to one other caller, using the "perfect negotiation" pattern from the WebRTC spec. */
  const connect = useCallback((id: string): Link => {
    const existing = links.current.get(id);
    if (existing) return existing;
    const pc = new RTCPeerConnection({ iceServers: iceServers.current });
    // Either side may offer first. When both do, the polite one gives way.
    const link: Link = { pc, polite: (myId ?? "") > id, makingOffer: false, ignoreOffer: false, pendingCandidates: [], restarts: 0, localCandidates: [], remoteCandidates: [], outbox: Promise.resolve() };
    links.current.set(id, link);
    setStatuses(previous => new Map(previous).set(id, "connecting"));
    const stream = localRef.current;
    if (stream) for (const track of stream.getTracks()) pc.addTrack(track, stream);
    pc.onnegotiationneeded = async () => {
      try {
        link.makingOffer = true;
        await pc.setLocalDescription();
        if (pc.localDescription) send(id, { description: pc.localDescription.toJSON() });
      } catch { /* a newer negotiation replaces this one */ } finally {
        link.makingOffer = false;
      }
    };
    pc.onicecandidate = ({ candidate }) => {
      if (!candidate) return;
      if (candidate.candidate) link.localCandidates.push(candidate.candidate);
      send(id, { candidate: candidate.toJSON() });
    };
    pc.ontrack = ({ track, streams: [remote] }) => {
      setStreams(previous => {
        const current = previous.get(id);
        const next = new Map(previous);
        if (remote) next.set(id, remote);
        else if (current) current.addTrack(track);
        else next.set(id, new MediaStream([track]));
        return next;
      });
    };
    // A restart finds a new route after a network change. Only one side starts it, so the two do
    // not collide, and it gives up after a few tries: without a relay some networks never connect.
    const fail = () => {
      if (links.current.get(id) !== link) return;
      setStatuses(previous => new Map(previous).set(id, "failed"));
      setFailures(previous => new Map(previous).set(id, diagnoseFailure(link.localCandidates, link.remoteCandidates)));
    };
    const restart = () => {
      if (link.polite || link.restarts >= MAX_ICE_RESTARTS || links.current.get(id) !== link) return;
      link.restarts++;
      link.localCandidates = [];
      link.remoteCandidates = [];
      const go = () => {
        if (links.current.get(id) !== link) return;
        pc.restartIce();
        arm();
      };
      if (iceNeedsRefresh.current || Date.now() - iceFetchedAt.current >= ICE_REFRESH_MS) {
        void loadIce().finally(go);
      } else {
        go();
      }
    };
    function arm() {
      clearTimeout(link.connectTimer);
      link.connectTimer = setTimeout(() => {
        if (pc.connectionState === "connected") return;
        fail();
        restart();
      }, CONNECT_TIMEOUT_MS);
    }
    link.arm = arm;
    arm();
    pc.onconnectionstatechange = () => {
      const state = pc.connectionState;
      clearTimeout(link.disconnectTimer);
      if (state === "connected") {
        clearTimeout(link.connectTimer);
        link.restarts = 0;
        setStatuses(previous => new Map(previous).set(id, "connected"));
        setFailures(previous => { if (!previous.has(id)) return previous; const next = new Map(previous); next.delete(id); return next; });
      }
      // A brief "disconnected" often heals by itself; one that lasts means the route is gone.
      if (state === "disconnected") link.disconnectTimer = setTimeout(restart, DISCONNECTED_RESTART_MS);
      if (state === "failed") {
        fail();
        restart();
      }
    };
    return link;
  }, [myId, send, loadIce]);

  const receive = useCallback(async (from: string, message: Signal) => {
    if (message.bye) { drop(from); return; }
    const link = connect(from);
    const { pc } = link;
    if (message.description) {
      const offerCollision = message.description.type === "offer" && (link.makingOffer || pc.signalingState !== "stable");
      link.ignoreOffer = !link.polite && offerCollision;
      if (link.ignoreOffer) return;
      await pc.setRemoteDescription(message.description);
      for (const candidate of link.pendingCandidates.splice(0)) await pc.addIceCandidate(candidate).catch(() => {});
      if (message.description.type === "offer") {
        await pc.setLocalDescription();
        if (pc.localDescription) send(from, { description: pc.localDescription.toJSON() });
      }
    } else if (message.candidate && !link.ignoreOffer) {
      if (message.candidate.candidate) link.remoteCandidates.push(message.candidate.candidate);
      if (!pc.remoteDescription) { link.pendingCandidates.push(message.candidate); return; }
      await pc.addIceCandidate(message.candidate).catch(() => { /* ignored offers bring stale candidates */ });
    }
  }, [connect, drop, send]);

  // Waits for setup messages from other callers while in the call.
  useEffect(() => {
    if (!joined || !myId) return;
    const controller = new AbortController();
    void (async () => {
      // Messages are acknowledged on the next request; until then the server sends them again, so
      // the ids already handled are remembered to skip repeats.
      let ack: number[] = [];
      const handled = new Set<number>();
      let failures = 0;
      while (!controller.signal.aborted) {
        try {
          const { signals } = await request<{ signals: { id: number; from: string; body: string }[] }>(`${path}/inbox`, {
            method: "POST", body: JSON.stringify({ sessionId, ack }), signal: controller.signal,
          });
          failures = 0;
          ack = signals.map(signal => signal.id);
          for (const signal of signals) {
            if (handled.has(signal.id)) continue;
            handled.add(signal.id);
            try { await receive(signal.from, JSON.parse(signal.body) as Signal); } catch { /* one bad message must not stop the call */ }
          }
          if (handled.size > 2000) for (const id of [...handled].slice(0, 1000)) handled.delete(id);
        } catch {
          if (controller.signal.aborted) return;
          failures++;
          await new Promise(resolve => setTimeout(resolve, Math.min(15_000, 1000 * 2 ** failures) * (0.7 + Math.random() * 0.6)));
        }
      }
    })();
    return () => controller.abort();
  }, [joined, myId, path, sessionId, receive]);

  // Connects to everyone who is in the call and lets go of those who left.
  const callers = viewers.filter(viewer => viewer.call && viewer.id !== myId);
  const callerKey = callers.map(viewer => viewer.id).sort().join(",");
  useEffect(() => {
    if (!joined || !myId) return;
    const wanted = new Set(callerKey ? callerKey.split(",") : []);
    for (const id of wanted) connect(id);
    const timers: ReturnType<typeof setTimeout>[] = [];
    for (const [id, link] of links.current) {
      if (wanted.has(id)) continue;
      // Someone who said goodbye is already gone. Someone whose heartbeat lapsed may be back soon.
      if (link.pc.connectionState === "connected") timers.push(setTimeout(() => drop(id), ABSENT_GRACE_MS));
      else drop(id);
    }
    return () => timers.forEach(clearTimeout);
  }, [joined, myId, callerKey, connect, drop]);

  // Marks who is talking, for the glow around their picture and to quiet the movie. One shared
  // audio engine, unlocked by the tap that joined the call (iOS keeps an engine made later silent);
  // each voice is attached once and detached when it leaves.
  const meters = useRef(new Map<string, { stream: MediaStream; source: MediaStreamAudioSourceNode; analyser: AnalyserNode; data: Float32Array<ArrayBuffer>; level: number; lastLoud: number }>());
  useEffect(() => {
    const context = audioContext();
    if (!context) return;
    const wanted = new Map<string, MediaStream>();
    if (joined) {
      if (local?.getAudioTracks().length) wanted.set("me", local);
      for (const [id, stream] of streams) if (stream.getAudioTracks().length) wanted.set(id, stream);
    }
    for (const [id, meter] of meters.current) {
      if (wanted.get(id) === meter.stream) continue;
      meter.source.disconnect();
      meters.current.delete(id);
    }
    for (const [id, stream] of wanted) {
      if (meters.current.has(id)) continue;
      try {
        const analyser = context.createAnalyser();
        analyser.fftSize = 512;
        const source = context.createMediaStreamSource(stream);
        source.connect(analyser);
        meters.current.set(id, { stream, source, analyser, data: new Float32Array(analyser.fftSize), level: 0, lastLoud: 0 });
      } catch { /* a stream without live audio yet; the next change tries again */ }
    }
  }, [joined, local, streams]);
  useEffect(() => {
    if (!joined) return;
    const timer = setInterval(() => {
      const now = Date.now();
      const loud = new Set<string>();
      for (const [id, meter] of meters.current) {
        meter.analyser.getFloatTimeDomainData(meter.data);
        let sum = 0;
        for (const sample of meter.data) sum += sample * sample;
        const rms = Math.sqrt(sum / meter.data.length);
        meter.level = Math.min(1, rms / (3 * SPEAKING_LEVEL));
        if (rms > SPEAKING_LEVEL) meter.lastLoud = now;
        if (now - meter.lastLoud < SPEAKING_HOLD_MS) loud.add(id);
      }
      setSpeaking(previous => (previous.size === loud.size && [...loud].every(id => previous.has(id)) ? previous : loud));
    }, 100);
    return () => clearInterval(timer);
  }, [joined]);
  useEffect(() => () => { for (const meter of meters.current.values()) meter.source.disconnect(); meters.current.clear(); }, []);

  const voiceLevel = useCallback((id: string) => meters.current.get(id)?.level ?? 0, []);

  // Keeps the call smooth on weak connections: caps each copy of the camera by how many people
  // receive one, then steps the picture down while the connection loses packets or lags, and back
  // up once it recovers. Sound always goes first; only the picture gives way.
  useEffect(() => {
    if (!joined) return;
    // Kept per connection, so a reconnect starts fresh.
    const steps = new WeakMap<RTCPeerConnection, number>();
    const goodStreak = new WeakMap<RTCPeerConnection, number>();
    const timer = setInterval(() => {
      const cap = VIDEO_BITRATE_BY_CALLERS[Math.min(links.current.size, VIDEO_BITRATE_BY_CALLERS.length - 1)]!;
      for (const [id, link] of links.current) {
        if (link.pc.connectionState !== "connected") continue;
        const pc = link.pc;
        void pc.getStats().then(report => {
          // What the other side reports about the video this browser sends them: how much got lost
          // on the way, and how long a round trip takes.
          let loss = 0, rtt = 0, limited = false;
          report.forEach(entry => {
            if (entry.type === "remote-inbound-rtp" && entry.kind === "video") {
              if (typeof entry.fractionLost === "number") loss = Math.max(loss, entry.fractionLost);
              if (typeof entry.roundTripTime === "number") rtt = Math.max(rtt, entry.roundTripTime);
            }
            if (entry.type === "candidate-pair" && entry.state === "succeeded" && entry.nominated && typeof entry.currentRoundTripTime === "number") rtt = Math.max(rtt, entry.currentRoundTripTime);
            if (entry.type === "outbound-rtp" && entry.kind === "video" && entry.qualityLimitationReason === "bandwidth") limited = true;
          });
          // The peer left while the numbers were being gathered.
          if (links.current.get(id) !== link) return;
          const quality: CallQuality = loss > 0.08 || rtt > 0.6 ? "poor" : loss > 0.02 || rtt > 0.3 || limited ? "fair" : "good";
          setQualities(previous => (previous.get(id) === quality ? previous : new Map(previous).set(id, quality)));
          // 0 is full quality; each step halves the bitrate and shrinks the picture. The browser
          // saying it is short of bandwidth counts as a reason to step down too.
          const step = steps.get(pc) ?? 0;
          // Stepping back up waits for a few good checks in a row, so quality does not see-saw.
          const streak = quality === "good" && !limited ? (goodStreak.get(pc) ?? 0) + 1 : 0;
          goodStreak.set(pc, streak);
          const next = quality === "poor" || limited ? Math.min(step + 1, 3) : streak >= 3 ? Math.max(step - 1, 0) : step;
          if (next < step) goodStreak.set(pc, 0);
          const changed = next !== step;
          steps.set(pc, next);
          for (const sender of link.pc.getSenders()) {
            if (sender.track?.kind !== "video") continue;
            const parameters = sender.getParameters();
            if (!parameters.encodings?.length) continue;
            const maxBitrate = Math.round(cap / 2 ** next);
            const scale = 2 ** Math.min(next, 2);
            const encoding = parameters.encodings[0]!;
            if (!changed && encoding.maxBitrate === maxBitrate) continue;
            encoding.maxBitrate = maxBitrate;
            encoding.scaleResolutionDownBy = scale;
            void sender.setParameters(parameters).catch(() => { /* some browsers refuse while negotiating */ });
          }
        }).catch(() => {});
      }
    }, QUALITY_CHECK_MS);
    return () => clearInterval(timer);
  }, [joined]);

  // Refreshes ICE servers while in a call so sessions longer than 2 hours keep valid relay credentials.
  useEffect(() => {
    joinedRef.current = joined;
    if (!joined) {
      if (iceTimer.current) { clearTimeout(iceTimer.current); iceTimer.current = null; }
      return;
    }
    scheduleIce(() => { void loadIce(); });
    return () => {
      joinedRef.current = false;
      if (iceTimer.current) { clearTimeout(iceTimer.current); iceTimer.current = null; }
    };
  }, [joined, loadIce, scheduleIce]);

  const join = useCallback(async () => {
    if (joined || joining) return;
    if (!navigator.mediaDevices?.getUserMedia || typeof RTCPeerConnection === "undefined") { setProblem("unsupported"); return; }
    // Still inside the tap: after the camera prompt below, iOS would no longer count it as one.
    unlockAudio();
    setJoining(true);
    setProblem(null);
    callEpoch.current += 1;
    // Relay logins are fetched alongside the camera prompt, so joining is no slower.
    const servers = loadIce();
    const voice = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
    let stream: MediaStream | null = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: voice, video: CAMERA });
    } catch (error) {
      const name = error instanceof DOMException ? error.name : "";
      // Without a camera, or with only the camera refused, join with the microphone alone.
      stream = await navigator.mediaDevices.getUserMedia({ audio: voice }).catch(() => null);
      if (!stream) setProblem(name === "NotAllowedError" || name === "SecurityError" ? "blocked" : name === "NotFoundError" ? "no-device" : "failed");
    }
    await servers;
    setJoining(false);
    if (!stream) { cancelIce(); return; }
    localRef.current = stream;
    setLocal(stream);
    setAudio(stream.getAudioTracks().length > 0);
    setVideo(stream.getVideoTracks().length > 0);
    setHasCamera(stream.getVideoTracks().length > 0);
    setJoined(true);
  }, [joined, joining, loadIce, cancelIce]);

  const leave = useCallback(() => {
    joinedRef.current = false;
    cancelIce();
    for (const id of [...links.current.keys()]) { send(id, { bye: true }); drop(id); }
    localRef.current?.getTracks().forEach(track => track.stop());
    localRef.current = null;
    setLocal(null);
    setJoined(false);
    setSpeaking(new Set());
  }, [cancelIce, drop, send]);

  // Hanging up when the page goes away keeps the camera light from staying on.
  useEffect(() => () => {
    joinedRef.current = false;
    cancelIce();
    localRef.current?.getTracks().forEach(track => track.stop());
    for (const link of links.current.values()) link.pc.close();
    links.current.clear();
  }, [cancelIce]);

  const dismissProblem = useCallback(() => setProblem(null), []);
  const toggleAudio = useCallback(() => {
    const tracks = localRef.current?.getAudioTracks() ?? [];
    if (!tracks.length) return;
    pushing.current = false;
    setHolding(false);
    const next = !tracks[0]!.enabled;
    for (const track of tracks) track.enabled = next;
    setAudio(next);
  }, []);
  /** Push to talk: while held, a muted microphone is on; letting go mutes it again. */
  const pushing = useRef(false);
  const [holding, setHolding] = useState(false);
  const holdToTalk = useCallback((active: boolean) => {
    const tracks = localRef.current?.getAudioTracks() ?? [];
    if (!tracks.length) return;
    if (active) {
      if (tracks[0]!.enabled) return;
      pushing.current = true;
      for (const track of tracks) track.enabled = true;
      setAudio(true);
      setHolding(true);
    } else if (pushing.current) {
      pushing.current = false;
      for (const track of tracks) track.enabled = false;
      setAudio(false);
      setHolding(false);
    }
  }, []);
  /**
   * Turning the camera off releases it, so its light goes out too; turning it on asks for it again.
   * The new picture replaces the old one on each connection without setting the call up again.
   */
  const toggleVideo = useCallback(async () => {
    const stream = localRef.current;
    if (!stream || !hasCamera) return;
    const current = stream.getVideoTracks()[0];
    if (current) {
      for (const link of links.current.values()) {
        for (const sender of link.pc.getSenders()) if (sender.track === current) void sender.replaceTrack(null).catch(() => {});
      }
      current.stop();
      stream.removeTrack(current);
      setVideo(false);
      return;
    }
    const camera = await navigator.mediaDevices.getUserMedia({ video: CAMERA }).catch(() => null);
    const track = camera?.getVideoTracks()[0];
    if (!track || localRef.current !== stream) { track?.stop(); return; }
    stream.addTrack(track);
    for (const link of links.current.values()) sendCamera(link.pc, track, stream);
    setVideo(true);
  }, [hasCamera]);

  /** Looks for a route to one caller again, for after someone turned off a VPN or changed network. */
  const retry = useCallback((id: string) => {
    const link = links.current.get(id);
    if (!link) return;
    link.restarts = 0;
    link.localCandidates = [];
    link.remoteCandidates = [];
    setStatuses(previous => new Map(previous).set(id, "connecting"));
    setFailures(previous => { const next = new Map(previous); next.delete(id); return next; });
    const go = () => {
      if (links.current.get(id) !== link) return;
      link.pc.restartIce();
      link.arm?.();
    };
    if (iceNeedsRefresh.current || Date.now() - iceFetchedAt.current >= ICE_REFRESH_MS) {
      void loadIce().finally(go);
    } else {
      go();
    }
  }, [loadIce]);

  const peers: CallPeer[] = joined ? callers.map(viewer => ({
    id: viewer.id,
    name: viewer.name,
    stream: streams.get(viewer.id) ?? null,
    status: statuses.get(viewer.id) ?? "connecting",
    state: viewer.call!,
    quality: qualities.get(viewer.id) ?? null,
    failure: failures.get(viewer.id) ?? null,
  })) : [];

  const hasMicrophone = Boolean(local?.getAudioTracks().length);

  return {
    joined, joining, problem, local, peers, speaking, voiceLevel, myId,
    /** What to report with presence: null outside the call. */
    state: joined ? { audio: audio && hasMicrophone, video: video && hasCamera } : null,
    audio: audio && hasMicrophone, video: video && hasCamera, hasCamera, hasMicrophone,
    /** Callers other than this viewer, whether or not this viewer has joined. */
    others: callers,
    join, leave, toggleAudio, toggleVideo, dismissProblem, retry,
    /** Whether the microphone is on only because someone holds the talk button. */
    holding, holdToTalk,
  };
}

export type Call = ReturnType<typeof useCall>;
