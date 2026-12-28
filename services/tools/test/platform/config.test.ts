import { describe, expect, it, vi } from "vitest";
import { loadFeedCopyTokens, loadPlatformAuthConfig } from "../../platform/config.ts";

const valid = {
  GOOGLE_CLIENT_ID: "google-client-id.apps.googleusercontent.com",
  GOOGLE_CLIENT_SECRET: "google-client-secret",
  BETTER_AUTH_SECRET: "a".repeat(32),
  AUTH_ALLOWED_GOOGLE_EMAIL: "owner@example.com",
  AUTH_ALLOWED_GOOGLE_SUBJECT: "108123456789012345678"
};

describe("platform authentication configuration", () => {
  it("keeps review login disabled by default", () => {
    expect(
      loadPlatformAuthConfig(valid, "https://tools.example.test")
    ).toEqual({
      publicOrigin: "https://tools.example.test",
      reviewAccount: undefined,
      googleClientId: valid.GOOGLE_CLIENT_ID,
      googleClientSecret: valid.GOOGLE_CLIENT_SECRET,
      secret: valid.BETTER_AUTH_SECRET,
      allowedGoogleEmail: valid.AUTH_ALLOWED_GOOGLE_EMAIL,
      allowedGoogleSubject: valid.AUTH_ALLOWED_GOOGLE_SUBJECT
    });
  });

  it.each([
    "GOOGLE_CLIENT_ID",
    "GOOGLE_CLIENT_SECRET",
    "BETTER_AUTH_SECRET",
    "AUTH_ALLOWED_GOOGLE_EMAIL",
    "AUTH_ALLOWED_GOOGLE_SUBJECT"
  ] as const)("fails closed when %s is missing", (name) => {
    expect(() =>
      loadPlatformAuthConfig({ ...valid, [name]: undefined }, "https://tools.example.test")
    ).toThrow(`Missing required environment variable: ${name}`);
  });

  it("uses the configured identity instead of a hardcoded email", () => {
    expect(loadPlatformAuthConfig({ ...valid, AUTH_ALLOWED_GOOGLE_EMAIL: " Other@Example.com " }, "https://tools.example.test").allowedGoogleEmail).toBe("other@example.com");
  });

  it("rejects weak secrets and malformed subject identifiers", () => {
    expect(() =>
      loadPlatformAuthConfig(
        { ...valid, BETTER_AUTH_SECRET: "short" },
        "https://tools.example.test"
      )
    ).toThrow("BETTER_AUTH_SECRET must be at least 32 non-whitespace characters");
    expect(() =>
      loadPlatformAuthConfig(
        { ...valid, AUTH_ALLOWED_GOOGLE_SUBJECT: "subject with spaces" },
        "https://tools.example.test"
      )
    ).toThrow("AUTH_ALLOWED_GOOGLE_SUBJECT must be a valid Google subject identifier");
  });
});

it("turns only the feed copy off when its tokens are missing or wrong", () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const write = "w".repeat(32), read = "r".repeat(32);
  expect(loadFeedCopyTokens({})).toBeUndefined();
  expect(log).not.toHaveBeenCalled();
  expect(loadFeedCopyTokens({ FEED_COPY_WRITE_TOKEN: write, FEED_COPY_READ_TOKEN: read })).toEqual({ write, read });
  for (const bad of ["", "short", `${"r".repeat(20)} ${"r".repeat(20)}`, write]) {
    expect(loadFeedCopyTokens({ FEED_COPY_WRITE_TOKEN: write, FEED_COPY_READ_TOKEN: bad })).toBeUndefined();
  }
  expect(log).toHaveBeenCalledTimes(4);
  expect(JSON.stringify(log.mock.calls)).not.toContain(write);
  log.mockRestore();
});
