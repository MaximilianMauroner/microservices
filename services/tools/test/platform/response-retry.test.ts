import { describe, expect, it, vi } from "vitest";
import { retryTransientFetch, retryTransientResponse } from "../../platform/response-retry.js";

describe("transient response retries", () => {
  it("keeps the final server error after the bounded retry budget", async () => {
    let attempts = 0;
    const response = await retryTransientResponse(async () => {
      attempts += 1;
      return new Response(null, { status: 503 });
    }, [0, 0]);

    expect(response.status).toBe(503);
    expect(attempts).toBe(3);
  });

  it("retries a server error until a read succeeds", async () => {
    const operation = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 500 }))
      .mockResolvedValueOnce(Response.json({ ok: true }));

    const response = await retryTransientResponse(operation, [0]);

    expect(response.status).toBe(200);
    expect(operation).toHaveBeenCalledTimes(2);
  });

  it("retries a browser network failure during a read", async () => {
    const fetcher = vi.fn()
      .mockRejectedValueOnce(new TypeError("network unavailable"))
      .mockResolvedValueOnce(Response.json({ ok: true }));

    const response = await retryTransientFetch(
      "https://tools.example.test/api/external-uploads",
      {},
      [0],
      fetcher
    );

    expect(response.status).toBe(200);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it("returns client errors without retrying", async () => {
    const fetcher = vi.fn().mockResolvedValue(new Response(null, { status: 401 }));

    const response = await retryTransientFetch(
      "https://tools.example.test/api/external-uploads",
      {},
      [0],
      fetcher
    );

    expect(response.status).toBe(401);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("refuses to retry a mutation", async () => {
    const fetcher = vi.fn();

    await expect(retryTransientFetch(
      "https://tools.example.test/api/external-uploads",
      { method: "POST" },
      [0],
      fetcher
    )).rejects.toThrow("only supports GET and HEAD requests");
    expect(fetcher).not.toHaveBeenCalled();
  });
});
