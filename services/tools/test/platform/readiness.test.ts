import { expect, it, vi } from "vitest";
import { checkReadiness } from "../../app/readiness.js";

it("isolates Publisher failure without hiding access or database outages", async () => {
  const publisher = async () => { throw new Error("offline"); };
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await expect(checkReadiness(publisher, [Promise.resolve()])).resolves.toBeUndefined();
    expect(log).toHaveBeenCalledWith(expect.stringContaining("publisher.unavailable"));
    for (const failure of ["access", "database"]) {
      await expect(checkReadiness(publisher, [Promise.reject(new Error(failure))])).rejects.toThrow(failure);
    }
  } finally { log.mockRestore(); }
});
