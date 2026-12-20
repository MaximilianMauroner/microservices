import { jellyfinServer } from "../../../products/watch/jellyfin-servers.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { authorizationHeader, chooseStream, deviceProfile, readStreamLimit, setStreamLimit, resolveStream, itemPoster, itemTitle, queueEntry, type JellyfinSession } from "../../../products/watch/jellyfin.js";

const SERVER = "https://jellyfin.mauroner.net";
const session: JellyfinSession = { server: SERVER, userId: "user1", userName: "Max", token: "tok123" };
const ITEM = "0123456789abcdef0123456789abcdef";

describe("chooseStream", () => {
  it("streams the original file when the browser plays it, signed with the viewer's token", () => {
    const stream = chooseStream(session, ITEM, {
      PlaySessionId: "play1",
      MediaSources: [{
        Id: "src1", Container: "mov,mp4,m4a", ETag: "etag1", SupportsDirectPlay: true,
        DefaultSubtitleStreamIndex: 3,
        MediaStreams: [
          { Type: "Subtitle", Index: 2, DeliveryMethod: "External", DeliveryUrl: "/Videos/x/src1/Subtitles/2/0/Stream.vtt", Language: "ger", DisplayTitle: "German" },
          { Type: "Subtitle", Index: 3, DeliveryMethod: "External", DeliveryUrl: "/Videos/x/src1/Subtitles/3/0/Stream.vtt?ApiKey=server", Language: "eng" },
          { Type: "Subtitle", Index: 4, DeliveryMethod: "Encode" },
          { Type: "Audio", Index: 1 },
        ],
      }],
    }, "device1");
    const url = new URL(stream.url);
    expect(url.origin + url.pathname).toBe(`${SERVER}/Videos/${ITEM}/stream.mov`);
    expect(Object.fromEntries(url.searchParams)).toEqual({ static: "true", mediaSourceId: "src1", deviceId: "device1", playSessionId: "play1", tag: "etag1", ApiKey: "tok123" });
    expect(stream).toMatchObject({ hls: false, method: "DirectStream", mediaSourceId: "src1", playSessionId: "play1" });
    // Only text subtitles delivered as files; a URL the server already signed is left alone.
    expect(stream.subtitles).toEqual([
      { src: `${SERVER}/Videos/x/src1/Subtitles/2/0/Stream.vtt?ApiKey=tok123`, label: "German", language: "ger", preferred: false },
      { src: `${SERVER}/Videos/x/src1/Subtitles/3/0/Stream.vtt?ApiKey=server`, label: "eng", language: "eng", preferred: true },
    ]);
  });

  it("plays Jellyfin's HLS conversion when the file can't be sent as it is", () => {
    const stream = chooseStream(session, ITEM, {
      PlaySessionId: "play2",
      MediaSources: [{ Id: "src2", SupportsDirectPlay: false, SupportsDirectStream: false, TranscodingUrl: `/videos/${ITEM}/master.m3u8?MediaSourceId=src2&VideoCodec=h264`, TranscodingSubProtocol: "hls" }],
    }, "device1");
    expect(stream.hls).toBe(true);
    expect(stream.method).toBe("Transcode");
    expect(stream.url).toBe(`${SERVER}/videos/${ITEM}/master.m3u8?MediaSourceId=src2&VideoCodec=h264&ApiKey=tok123`);
  });

  it("explains when Jellyfin can't or won't play the video", () => {
    expect(() => chooseStream(session, ITEM, { ErrorCode: "NotAllowed" })).toThrow("may not play this video");
    expect(() => chooseStream(session, ITEM, { MediaSources: [] })).toThrow("no playable file");
    expect(() => chooseStream(session, ITEM, { MediaSources: [{ Id: "s" }] })).toThrow("can't convert it");
  });
});

describe("playback negotiation", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("saves a cap per account and server and restores Auto independently", () => {
    const values = new Map<string, string>();
    vi.stubGlobal("window", { localStorage: {
      getItem: (key: string) => values.get(key),
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    }, dispatchEvent: vi.fn() });
    const other = { ...session, userId: "user2" };
    setStreamLimit(session, "4");
    setStreamLimit(other, "12");
    expect(readStreamLimit(session)).toBe(4);
    expect(readStreamLimit({ ...session, server: "https://other.invalid" })).toBeNull();
    setStreamLimit(session, "auto");
    expect(readStreamLimit(session)).toBeNull();
    expect(readStreamLimit(other)).toBe(12);
  });

  it("applies an explicit viewer limit during the first negotiation, including direct play", async () => {
    const fetch = vi.fn(async (_url: string, options: RequestInit) => {
      const body = JSON.parse(String(options.body));
      expect(body.MaxStreamingBitrate).toBe(4_000_000);
      expect(body.DeviceProfile.MaxStreamingBitrate).toBe(4_000_000);
      expect(body.DeviceProfile.MaxStaticBitrate).toBe(4_000_000);
      return Response.json({ MediaSources: [{ Id: "small", SupportsDirectPlay: true }] });
    });
    vi.stubGlobal("fetch", fetch);
    const result = await resolveStream(session, ITEM, deviceProfile(() => false), undefined, 8, false, 4);
    expect(result.method).toBe("DirectStream");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("uses a later direct-play version before a remux or conversion, including its subtitles", async () => {
    const fetch = vi.fn(async () => Response.json({ MediaSources: [
      { Id: "convert", TranscodingUrl: "/master.m3u8" },
      { Id: "remux", SupportsDirectStream: true },
      { Id: "original", SupportsDirectPlay: true, MediaStreams: [
        { Type: "Subtitle", DeliveryMethod: "External", DeliveryUrl: "/original.vtt", Language: "en" },
      ] },
    ] }));
    vi.stubGlobal("fetch", fetch);
    const result = await resolveStream(session, ITEM, deviceProfile(() => false), undefined, 4);
    expect(result.mediaSourceId).toBe("original");
    expect(result.subtitles[0]?.src).toContain("/original.vtt");
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([undefined, 4, 12, 20] as const)("limits conversions at %s Mbps and uses the matching session", async rate => {
    const limits: number[] = [];
    vi.stubGlobal("fetch", async (_url: string, options: RequestInit) => {
      const body = JSON.parse(String(options.body));
      limits.push(body.MaxStreamingBitrate);
      expect(body.DeviceProfile.MaxStreamingBitrate).toBe(body.MaxStreamingBitrate);
      return Response.json({ PlaySessionId: String(body.MaxStreamingBitrate), MediaSources: [
        { Id: "unavailable" }, { Id: "convert", TranscodingUrl: "/master.m3u8" },
      ] });
    });
    const result = await resolveStream(session, ITEM, deviceProfile(() => false), undefined, rate);
    const expected = (rate ?? 8) * 1_000_000;
    expect(limits).toEqual(rate === 20 ? [20_000_000] : [20_000_000, expected]);
    expect(result.playSessionId).toBe(String(expected));
    expect(result.mediaSourceId).toBe("convert");
  });
});

describe("conversion after a failed original", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("asks Jellyfin for a full conversion at the chosen quality, without the original", async () => {
    const bodies: Record<string, unknown>[] = [];
    vi.stubGlobal("fetch", async (_url: string, options: RequestInit) => {
      bodies.push(JSON.parse(String(options.body)));
      return Response.json({ MediaSources: [{ Id: "convert", TranscodingUrl: "/master.m3u8", TranscodingSubProtocol: "hls" }] });
    });
    const result = await resolveStream(session, ITEM, deviceProfile(() => true), undefined, 6, true);
    expect(result).toMatchObject({ method: "Transcode", hls: true, mediaSourceId: "convert" });
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({ MaxStreamingBitrate: 6_000_000, EnableDirectPlay: false, EnableDirectStream: false, EnableTranscoding: true, AllowVideoStreamCopy: false, AllowAudioStreamCopy: false });
  });

  it("explains when Jellyfin offers only the original again", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ MediaSources: [{ Id: "original", SupportsDirectPlay: true }] }));
    await expect(resolveStream(session, ITEM, deviceProfile(() => true), undefined, 8, true)).rejects.toThrow("can't convert this video");
  });
});

describe("deviceProfile", () => {
  const codecs = (profile: Record<string, unknown>) => (profile.DirectPlayProfiles as { Container: string; VideoCodec: string; AudioCodec: string }[]);

  it("asks for H.264 and AAC everywhere, and converts the rest over HLS", () => {
    const profile = deviceProfile(() => false);
    expect(codecs(profile)).toEqual([{ Type: "Video", Container: "mp4,m4v,mov", VideoCodec: "h264", AudioCodec: "aac,mp3" }]);
    expect(profile.TranscodingProfiles).toEqual([expect.objectContaining({ Protocol: "hls", Container: "ts", VideoCodec: "h264", AudioCodec: "aac" })]);
    expect(profile.SubtitleProfiles).toEqual([{ Format: "vtt", Method: "External" }]);
  });

  it("adds what the browser says it plays", () => {
    const profile = deviceProfile(type => type.includes("hvc1") || type.includes("ac-3") || type.includes("vp9"));
    expect(codecs(profile)[0]).toMatchObject({ VideoCodec: "h264,hevc", AudioCodec: "aac,mp3,ac3" });
    expect(codecs(profile)[1]).toMatchObject({ Container: "webm" });
  });
});

describe("helpers", () => {
  it("builds Jellyfin's sign-in header without letting quotes break it", () => {
    expect(authorizationHeader(undefined, "Safari on iPad", "dev1")).toBe('MediaBrowser Client="Watch Together", Device="Safari on iPad", DeviceId="dev1", Version="1.0.0"');
    expect(authorizationHeader('t"o,k', "a\"b", "d")).toBe('MediaBrowser Client="Watch Together", Device="ab", DeviceId="d", Version="1.0.0", Token="tok"');
  });

  it("names episodes with their show and number, and films with their year", () => {
    expect(itemTitle({ Id: "1", Type: "Episode", Name: "Pilot", SeriesName: "Show", ParentIndexNumber: 1, IndexNumber: 2 })).toBe("Show · S1E2 · Pilot");
    expect(itemTitle({ Id: "1", Type: "Episode", Name: "Special", SeriesName: "Show" })).toBe("Show · Special");
    expect(itemTitle({ Id: "1", Type: "Movie", Name: "Film", ProductionYear: 2024 })).toBe("Film (2024)");
    expect(itemTitle({ Id: "1", Type: "Video" })).toBe("Untitled");
  });

  it("queues an item by its Jellyfin link, name and length, and finds a poster", () => {
    expect(queueEntry(session, { Id: ITEM, Type: "Movie", Name: "Film", RunTimeTicks: 54_000_000_000 })).toEqual({ url: `${SERVER}/web/#/details?id=${ITEM}`, title: "Film", duration: 5400 });
    expect(itemPoster(SERVER, { Id: "e", SeriesId: "s", SeriesPrimaryImageTag: "t" }, 96)).toBe(`${SERVER}/Items/s/Images/Primary?fillHeight=96&quality=80&tag=t`);
    expect(itemPoster(SERVER, { Id: "e" }, 96)).toBeNull();
  });
});

describe("custom servers", () => {
  it("normalizes a Jellyfin web home and preserves the port and base path", () => {
    expect(jellyfinServer(" https://MEDIA.example:8443/jellyfin/web/index.html ")).toBe("https://media.example:8443/jellyfin");
    expect(jellyfinServer("https://media.example/")).toBe("https://media.example");
  });

  it.each(["http://media.example", "https://u:p@media.example", "https://media.example/?token=x", "https://media.example/#secret", "bad"])("rejects %s", value => {
    expect(jellyfinServer(value)).toBeNull();
  });

  it("keeps the proxy prefix once and never signs a foreign URL", () => {
    const play = (path: string) => chooseStream({ ...session, server: "https://media.example/jf" }, ITEM,
      { MediaSources: [{ Id: "v", TranscodingUrl: path }] }, "device");
    for (const path of ["/jf/video.m3u8", "/video.m3u8", "video.m3u8"]) {
      expect(play(path).url).toBe("https://media.example/jf/video.m3u8?ApiKey=tok123");
    }
    expect(() => play("//other.example/video.m3u8")).toThrow("another server");
  });
});
