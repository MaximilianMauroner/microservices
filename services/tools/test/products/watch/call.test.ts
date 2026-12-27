import { describe, expect, it, vi } from "vitest";
import { applyIceServers, diagnoseFailure, ICE_REFRESH_MS, sendCamera } from "../../../products/watch/call.js";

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
});
