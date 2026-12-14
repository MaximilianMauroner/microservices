import { describe, expect, it } from "vitest";
import { diagnoseFailure } from "../../../products/watch/call.js";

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
