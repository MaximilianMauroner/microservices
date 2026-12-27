// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vitest";
import { applyIceServers, diagnoseFailure, ICE_REFRESH_MS, sendCamera, useCall } from "../../../products/watch/call.js";
import { request } from "../../../products/watch/client.js";

vi.mock("../../../products/watch/client.js", () => ({ request: vi.fn() }));
vi.mock("../../../products/watch/audio.js", () => ({ audioContext: () => null, unlockAudio: () => {} }));

const host = "candidate:1 1 udp 2122260223 4b1f6a2e-1c8d-4a55-9d6c-3f2e1a0b9c7d.local 54321 typ host generation 0";
const srflx = "candidate:2 1 udp 1686052607 203.0.113.5 46154 typ srflx raddr 0.0.0.0 rport 0 generation 0";
const relay = "candidate:3 1 udp 41885439 198.51.100.7 50000 typ relay raddr 203.0.113.5 rport 46154 generation 0";
const ipv6 = "candidate:4 1 udp 2122262783 2a02:1210:5a00:1:aaaa:bbbb:cccc:dddd 53211 typ host generation 0";
const linkLocal = "candidate:5 1 udp 2122262783 fe80::1 53211 typ host generation 0";

describe("call failure diagnosis", () => {
  it("blames the other side when it sent no routes", () => {
    expect(diagnoseFailure([host, srflx], [])).toBe("blocked-there");
  });

  it("blames this network when nothing reached the internet", () => {
    expect(diagnoseFailure([host, linkLocal], [host, srflx])).toBe("blocked-here");
  });

  it("calls both networks strict when both reached the internet", () => {
    expect(diagnoseFailure([host, srflx], [host, srflx])).toBe("strict");
  });

  it("counts a public IPv6 address or a relay as reaching out", () => {
    expect(diagnoseFailure([ipv6], [srflx])).toBe("strict");
    expect(diagnoseFailure([relay], [srflx])).toBe("strict");
  });
});

describe("turning the camera on during a call", () => {
  const track = { kind: "video" } as MediaStreamTrack, stream = {} as MediaStream;
  const connection = (direction?: string) => {
    const video = { direction, receiver: { track: { kind: "video" } }, sender: { track: null, replaceTrack: vi.fn(async () => undefined), setStreams: vi.fn() } };
    const audio = { direction: "sendrecv", receiver: { track: { kind: "audio" } }, sender: { track: {} } };
    const addTrack = vi.fn();
    return { video, addTrack, pc: { getTransceivers: () => direction ? [audio, video] : [audio], addTrack } as unknown as RTCPeerConnection };
  };

  it("starts sending to someone who joined while it was off", () => {
    const { pc, video, addTrack } = connection("recvonly");
    sendCamera(pc, track, stream);
    expect(video.sender.replaceTrack).toHaveBeenCalledWith(track);
    expect(video.direction).toBe("sendrecv");
    expect(addTrack).not.toHaveBeenCalled();
  });

  it("leaves a connection that already sends video as it is, and adds video where there was none", () => {
    const sending = connection("sendrecv");
    sendCamera(sending.pc, track, stream);
    expect(sending.video.sender.setStreams).not.toHaveBeenCalled();
    const none = connection();
    sendCamera(none.pc, track, stream);
    expect(none.addTrack).toHaveBeenCalledWith(track, stream);
  });
});

describe("refreshing ICE servers during long calls", () => {
  it("refreshes well before 2-hour credentials expire and updates open peer connections", () => {
    expect(ICE_REFRESH_MS).toBeLessThan(90 * 60 * 1000);
    const fresh: RTCIceServer[] = [{ urls: ["turns:turn.example.test:443?transport=tcp"], username: "u2", credential: "c2" }];
    const active = { connectionState: "connected" as RTCPeerConnectionState, setConfiguration: vi.fn() };
    const closed = { connectionState: "closed" as RTCPeerConnectionState, setConfiguration: vi.fn() };
    const failing = { connectionState: "connected" as RTCPeerConnectionState, setConfiguration: vi.fn(() => { throw new Error("unsupported"); }) };

    applyIceServers([active, closed, failing], fresh);

    expect(active.setConfiguration).toHaveBeenCalledWith({ iceServers: fresh });
    expect(closed.setConfiguration).not.toHaveBeenCalled();
    expect(failing.setConfiguration).toHaveBeenCalledWith({ iceServers: fresh });
  });

  it("keeps valid relay servers on temporary outage, retries with backoff, and re-fetches before retry", async () => {
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
    vi.stubGlobal("crypto", { subtle: { digest: async () => new Uint8Array(32) } });
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia: async () => ({ getTracks: () => [], getVideoTracks: () => [], getAudioTracks: () => [] }) },
    });

    const restarts: RTCConfiguration[] = [];
    let pc!: { config: RTCConfiguration; connectionState: RTCPeerConnectionState };
    vi.stubGlobal("RTCPeerConnection", class {
      connectionState: RTCPeerConnectionState = "connected";
      config: RTCConfiguration;
      constructor(config: RTCConfiguration) { this.config = config; pc = this; }
      setConfiguration(config: RTCConfiguration) { this.config = config; }
      getStats() { return Promise.resolve([]); }
      getSenders() { return []; }
      restartIce() { restarts.push(this.config); }
      close() { this.connectionState = "closed"; }
    });

    const turn1 = { iceServers: [{ urls: ["turn:turn1.example.invalid"], username: "u1", credential: "c1" }] };
    const turn2 = { iceServers: [{ urls: ["turn:turn2.example.invalid"], username: "u2", credential: "c2" }] };
    const degraded = { iceServers: [{ urls: ["stun:stun.example.invalid"] }], relayUnavailable: true };
    const responses = [turn1, degraded, degraded, turn2];
    let iceCalls = 0;
    vi.mocked(request).mockImplementation(async (path: string) => {
      if (path.endsWith("/inbox")) return new Promise(() => {});
      if (!path.endsWith("/ice")) return null;
      const next = responses[Math.min(iceCalls, responses.length - 1)]!;
      iceCalls += 1;
      return next;
    });

    const peerId = "ffffffffffffffff";
    let call!: ReturnType<typeof useCall>;
    function Harness() {
      call = useCall("room-token", "session-1234567890", [{ id: peerId, name: "Peer", call: { audio: true, video: false } }]);
      return null;
    }

    const root = createRoot(document.createElement("div"));
    try {
      await act(async () => { root.render(createElement(Harness)); });
      await act(async () => { await call.join(); });
      expect(pc.config).toEqual(turn1);
      expect(iceCalls).toBe(1);

      // Scheduled refresh at 45m hits temporary outage: keep turn1, do not replace with STUN-only.
      await act(async () => { await vi.advanceTimersByTimeAsync(ICE_REFRESH_MS); });
      expect(iceCalls).toBe(2);
      expect(pc.config).toEqual(turn1);

      // Pressing retry before backoff fires triggers a fresh lookup before restartIce(), still keeping turn1 if outage persists.
      await act(async () => { call.retry(peerId); await Promise.resolve(); });
      expect(iceCalls).toBe(3);
      expect(restarts).toEqual([turn1]);
      expect(pc.config).toEqual(turn1);

      // Backoff timer fires soon (< 1 minute) and recovers turn2 once provider is back.
      await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
      expect(iceCalls).toBe(4);
      expect(pc.config).toEqual(turn2);
    } finally {
      await act(async () => { root.unmount(); });
      vi.mocked(request).mockReset();
      vi.useRealTimers();
    }
  });

  it("shares one in-flight ICE lookup across timer and retry, cancels it on leave, and ignores late results", async () => {
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
    vi.stubGlobal("crypto", { subtle: { digest: async () => new Uint8Array(32) } });
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: { getUserMedia: async () => ({ getTracks: () => [], getVideoTracks: () => [], getAudioTracks: () => [] }) },
    });

    const restarts: RTCConfiguration[] = [];
    let pc!: { config: RTCConfiguration; connectionState: RTCPeerConnectionState };
    vi.stubGlobal("RTCPeerConnection", class {
      connectionState: RTCPeerConnectionState = "connected";
      config: RTCConfiguration;
      constructor(config: RTCConfiguration) { this.config = config; pc = this; }
      setConfiguration(config: RTCConfiguration) { this.config = config; }
      getStats() { return Promise.resolve([]); }
      getSenders() { return []; }
      restartIce() { restarts.push(this.config); }
      close() { this.connectionState = "closed"; }
    });

    const turn1 = { iceServers: [{ urls: ["turn:turn1.example.invalid"], username: "u1", credential: "c1" }] };
    const stale = { iceServers: [{ urls: ["turn:stale.example.invalid"], username: "u-stale", credential: "c-stale" }] };
    const requests: Array<{ resolve: (value: unknown) => void; reject: (reason?: unknown) => void; signal?: AbortSignal | null }> = [];
    vi.mocked(request).mockImplementation(async (path: string, init?: RequestInit) => {
      if (path.endsWith("/inbox")) return new Promise(() => {});
      if (!path.endsWith("/ice")) return null;
      let resolve!: (value: unknown) => void;
      let reject!: (reason?: unknown) => void;
      const promise = new Promise<unknown>((res, rej) => { resolve = res; reject = rej; });
      requests.push({ resolve, reject, signal: init?.signal });
      if (requests.length === 1) return turn1;
      if (requests.length === 3) throw new Error("offline");
      return promise;
    });

    const peerId = "ffffffffffffffff";
    let call!: ReturnType<typeof useCall>;
    function Harness() {
      call = useCall("room-token", "session-1234567890", [{ id: peerId, name: "Peer", call: { audio: true, video: false } }]);
      return null;
    }

    const root = createRoot(document.createElement("div"));
    try {
      await act(async () => { root.render(createElement(Harness)); });
      await act(async () => { await call.join(); });
      expect(requests).toHaveLength(1);

      // Scheduled refresh opens one request; pressing retry while it is in flight shares it.
      await act(async () => { await vi.advanceTimersByTimeAsync(ICE_REFRESH_MS); });
      expect(requests).toHaveLength(2);
      await act(async () => { call.retry(peerId); });
      expect(requests).toHaveLength(2);

      // Leaving cancels the shared lookup; resolving it late must not restart, schedule timers, or overwrite iceServers.
      await act(async () => { call.leave(); });
      expect(requests[1]!.signal?.aborted).toBe(true);
      await act(async () => {
        requests[1]!.resolve(stale);
        await vi.advanceTimersByTimeAsync(ICE_REFRESH_MS * 2);
      });
      expect(restarts).toHaveLength(0);
      expect(requests).toHaveLength(2);

      // Re-joining when /ice fails must not see the stale response that resolved after leaving.
      await act(async () => { await call.join(); });
      expect(requests).toHaveLength(3);
      expect(pc.config).not.toEqual(stale);
    } finally {
      await act(async () => { root.unmount(); });
      vi.mocked(request).mockReset();
      vi.useRealTimers();
    }
  });
});
