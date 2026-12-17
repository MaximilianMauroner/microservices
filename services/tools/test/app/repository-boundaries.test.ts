import { describe, expect, it } from "vitest";
import { feedbackSubmissions } from "../../platform/database/postgres-schema.js";

describe("repository runtime boundaries", () => {
  it("does not persist respondent network or browser identifiers in Feedback submissions", () => {
    const columns = Object.keys(feedbackSubmissions);
    for (const forbidden of ["ip", "ipAddress", "ip_address", "userAgent", "user_agent", "referrer", "referer", "cookie", "cookies"]) {
      expect(columns).not.toContain(forbidden);
    }
  });
});
