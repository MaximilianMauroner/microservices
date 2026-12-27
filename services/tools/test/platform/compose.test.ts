import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { loadPlatformConfig } from "../../platform/config.js";

it("starts the local platform with distinct feedback and Bodyshop keys", () => {
  const compose = readFileSync(new URL("../../../../compose.yaml", import.meta.url), "utf8");
  const environment = compose.split("\n  platform:")[1]!.split("\n    environment:\n")[1]!.split("\n    command:")[0]!;
  const env = Object.fromEntries([...environment.matchAll(/^      (\w+): (.+)$/gm)].map(([, key, value]) => [key, value]));
  const config = loadPlatformConfig(env);
  expect(config.bodyshopEncryptionKey).not.toEqual(config.feedbackEncryptionKey);
});
