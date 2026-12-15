import { describe, expect, it } from "vitest";
import { createYouTubeLookup, playlistIdOf, readClock, readPlaylist } from "../../../products/watch/youtube.js";
import { linksInAddress, videoLinksIn } from "../../../products/watch/comforts.js";

const lockup = (videoId: string, title: string, badge?: string) => ({
  lockupViewModel: {
    contentId: videoId, contentType: "LOCKUP_CONTENT_TYPE_VIDEO",
    contentImage: { thumbnailViewModel: { overlays: [{ thumbnailBottomOverlayViewModel: { badges: badge ? [{ thumbnailBadgeViewModel: { text: badge } }] : [] } }] } },
    metadata: { lockupMetadataViewModel: { title: { content: title } } },
  },
});

describe("YouTube facts", () => {
  it("reads clock lengths", () => {
    expect(readClock("3:55")).toBe(235);
    expect(readClock("1:02:03")).toBe(3723);
    expect(readClock("LIVE")).toBeUndefined();
    expect(readClock("")).toBeUndefined();
  });

  it("reads a playlist page in either layout, once per video", () => {
    const page = {
      header: { pageHeaderViewModel: { title: { dynamicTextViewModel: { text: { content: "Road trip" } } } } },
      items: [lockup("aaaaaaaaaaa", "First", "3:55"), lockup("bbbbbbbbbbb", "Live one", "LIVE"), lockup("aaaaaaaaaaa", "First again"),
        { playlistVideoRenderer: { videoId: "ccccccccccc", title: { runs: [{ text: "Old style" }] }, lengthSeconds: "61" } },
        { lockupViewModel: { contentId: "PLnot", contentType: "LOCKUP_CONTENT_TYPE_PLAYLIST" } }],
    };
    expect(readPlaylist(page)).toEqual({
      title: "Road trip",
      entries: [{ videoId: "aaaaaaaaaaa", title: "First", duration: 235 }, { videoId: "bbbbbbbbbbb", title: "Live one" }, { videoId: "ccccccccccc", title: "Old style", duration: 61 }],
    });
  });

  it("knows playlist links from video links", () => {
    expect(playlistIdOf("https://www.youtube.com/playlist?list=PLFgquLnL59alCl_2TQvOiD5Vgm1hCaGSI&si=x")).toBe("PLFgquLnL59alCl_2TQvOiD5Vgm1hCaGSI");
    expect(playlistIdOf("youtube.com/playlist?list=PLabcdefghij")).toBe("PLabcdefghij");
    expect(playlistIdOf("https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PLabcdefghij")).toBeNull();
    expect(playlistIdOf("https://example.test/playlist?list=PLabcdefghij")).toBeNull();
    expect(playlistIdOf("https://www.youtube.com/playlist?list=bad id")).toBeNull();
  });

  it("asks the player page for a title and length, and falls back to oEmbed", async () => {
    const asked: string[] = [];
    const fetcher = (async (input: string | URL | Request) => {
      const url = String(input);
      asked.push(url.split("?")[0]!);
      if (url.includes("/player")) return Response.json({ videoDetails: { lengthSeconds: "213" } });
      return Response.json({ title: "From oEmbed" });
    }) as typeof fetch;
    expect(await createYouTubeLookup(fetcher).video("dQw4w9WgXcQ")).toEqual({ title: "From oEmbed", duration: 213 });
    expect(asked).toEqual(["https://www.youtube.com/youtubei/v1/player", "https://www.youtube.com/oembed"]);
    expect(await createYouTubeLookup(fetcher).video("nope")).toEqual({});
  });

  it("finds video links in pasted and shared text", () => {
    expect(videoLinksIn("look https://youtu.be/dQw4w9WgXcQ and https://example.test/page lol")).toEqual(["https://youtu.be/dQw4w9WgXcQ"]);
    expect(videoLinksIn("https://www.youtube.com/playlist?list=PLabcdefghij")).toHaveLength(1);
    expect(linksInAddress("?add=https%3A%2F%2Fyoutu.be%2FdQw4w9WgXcQ&add=https%3A%2F%2Fcdn.example.test%2Fa.mp4")).toEqual(["https://youtu.be/dQw4w9WgXcQ", "https://cdn.example.test/a.mp4"]);
    expect(linksInAddress("?title=Hi&text=Watch%20this%20https%3A%2F%2Fyoutu.be%2FdQw4w9WgXcQ&url=https%3A%2F%2Fyoutu.be%2FdQw4w9WgXcQ")).toEqual(["https://youtu.be/dQw4w9WgXcQ"]);
    expect(linksInAddress("?resume=1")).toEqual([]);
  });
});
