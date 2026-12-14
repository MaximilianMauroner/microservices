import { describe, expect, it } from "vitest";
import { createYouTubeComments, readCommentPage } from "../../../products/watch/comments.js";

/** Shaped like a youtubei/v1/next response for a page of comments, trimmed to what is read. */
const page = {
  onResponseReceivedEndpoints: [{
    reloadContinuationItemsCommand: {
      continuationItems: [
        { commentsHeaderRenderer: { countText: { runs: [{ text: "3,404" }, { text: " Comments" }] } } },
        { commentThreadRenderer: {
          replies: { commentRepliesRenderer: { contents: [{ continuationItemRenderer: { continuationEndpoint: { continuationCommand: { token: "REPLIES" } } } }] } },
          commentViewModel: { commentViewModel: { commentId: "c1" } },
        } },
        { continuationItemRenderer: { continuationEndpoint: { continuationCommand: { token: "NEXT_PAGE" } } } },
      ],
    },
  }],
  frameworkUpdates: { entityBatchUpdate: { mutations: [
    { payload: { commentEntityPayload: {
      properties: { commentId: "c1", content: { content: "Karsten sleeps more than I do" }, publishedTime: "5 days ago" },
      author: { displayName: "@dnnsbsn" },
      toolbar: { likeCountNotliked: "3.6K ", replyCount: "32" },
    } } },
    { payload: { commentEntityPayload: { properties: { commentId: "c2", content: { content: "" } }, author: { displayName: "@empty" }, toolbar: {} } } },
  ] } },
};

describe("readCommentPage", () => {
  it("reads comments, the total and the next page, not a thread's replies", () => {
    expect(readCommentPage(page)).toEqual({
      comments: [{ id: "c1", author: "@dnnsbsn", text: "Karsten sleeps more than I do", likes: "3.6K", published: "5 days ago", replies: 32 }],
      next: "NEXT_PAGE",
      total: "3,404 Comments",
    });
  });
});

describe("createYouTubeComments", () => {
  it("finds the first page through the watch page and caches it", async () => {
    const calls: string[] = [];
    const fetcher = (async (input: string | URL | Request) => {
      const url = String(input);
      calls.push(url);
      if (url.includes("/watch?v=")) {
        const initial = { contents: { itemSectionRenderer: { sectionIdentifier: "comment-item-section", contents: [{ continuationItemRenderer: { continuationEndpoint: { continuationCommand: { token: "FIRST" } } } }] } } };
        return new Response(`<script>"INNERTUBE_CLIENT_VERSION":"2.1"</script><script>var ytInitialData = ${JSON.stringify(initial)};</script>`);
      }
      return Response.json(page);
    }) as typeof fetch;
    const lookup = createYouTubeComments(fetcher);
    expect((await lookup("U9okKOlpFQY", null))?.comments).toHaveLength(1);
    await lookup("U9okKOlpFQY", null);
    expect(calls).toHaveLength(2);
  });

  it("gives null instead of failing when YouTube refuses", async () => {
    const lookup = createYouTubeComments((async () => new Response("no", { status: 429 })) as unknown as typeof fetch);
    expect(await lookup("U9okKOlpFQY", null)).toBeNull();
  });
});
