import { loadConfig as loadArtifactConfig } from "#publisher";
import { loadConfig as loadToolsConfig } from "#dashboard";
import { parseFeedbackEncryptionKey } from "../products/feedback/encryption.js";
import { loadReviewAccount, type ReviewAccount } from "./auth/review-account.js";
import { parseEncryptionKey } from "./security/sealed.js";
import { loadRelayConfig } from "../products/watch/relay.js";

type Environment = Readonly<Record<string, string | undefined>>;

export function loadPlatformConfig(env: Environment = process.env) {
  const publicOrigin = required(env, "PUBLIC_ORIGIN");
  const databaseUrl = required(env, "DATABASE_URL");
  const port = env.PORT ?? "3000";
  const readOnly = optionalBoolean(env.PLATFORM_READ_ONLY, "PLATFORM_READ_ONLY");
  if (readOnly && env.NODE_ENV === "production") {
    throw new Error("PLATFORM_READ_ONLY is unavailable in production");
  }

  const tools = loadToolsConfig({
    ...env,
    PORT: port,
    PUBLIC_ORIGIN: publicOrigin,
    ...bucketEnvironment(env, "TOOLS")
  });
  const artifact = loadArtifactConfig({
    ...env,
    PORT: port,
    PUBLIC_BASE_URL: publicOrigin,
    ...bucketEnvironment(env, "ARTIFACT")
  });
  return {
    port: tools.port,
    readOnly,
    publicOrigin: tools.trustedOrigin,
    databaseUrl,
    feedbackEncryptionKey: parseFeedbackEncryptionKey(env.FEEDBACK_ENCRYPTION_KEY),
    bodyshopEncryptionKey: parseEncryptionKey("BODYSHOP_ENCRYPTION_KEY", env.BODYSHOP_ENCRYPTION_KEY),
    auth: loadPlatformAuthConfig(env, tools.trustedOrigin),
    watchRelay: loadRelayConfig(env),
    /** Without it the agent API answers 503 and the pages still work. */
    reviewsAgentToken: env.REVIEWS_AGENT_TOKEN?.trim() ? secret(env.REVIEWS_AGENT_TOKEN.trim(), "REVIEWS_AGENT_TOKEN") : undefined,
    feedCopyTokens: loadFeedCopyTokens(env),
    tools,
    artifact,
    towerHeartbeatToken: secret(
      required(env, "TOWER_HEARTBEAT_TOKEN"),
      "TOWER_HEARTBEAT_TOKEN"
    ),
    towerHeartbeatStaleAfterMs: positiveInteger(
      env.TOWER_HEARTBEAT_STALE_AFTER_MS,
      40 * 60 * 1000,
      "TOWER_HEARTBEAT_STALE_AFTER_MS"
    )
  };
}

/** Without two good tokens only the feed copy is off and answers 503. A mistake here must not stop all of Tools. */
export function loadFeedCopyTokens(env: Environment) {
  const write = env.FEED_COPY_WRITE_TOKEN?.trim() ?? "", read = env.FEED_COPY_READ_TOKEN?.trim() ?? "";
  if (!write && !read) return undefined;
  if (write !== read && [write, read].every((one) => one.length >= 32 && !/\s/.test(one))) return { write, read };
  console.error(JSON.stringify({ event: "feed_copy.off", reason: "FEED_COPY_WRITE_TOKEN and FEED_COPY_READ_TOKEN must differ and each have at least 32 non-whitespace characters" }));
  return undefined;
}

export type PlatformAuthConfig = Omit<ReturnType<typeof loadPlatformAuthConfig>, "reviewAccount"> & { reviewAccount?: ReviewAccount };

export function loadPlatformAuthConfig(
  env: Environment,
  publicOrigin: string
) {
  return {
    publicOrigin,
    reviewAccount: loadReviewAccount(env),
    googleClientId: required(env, "GOOGLE_CLIENT_ID"),
    googleClientSecret: required(env, "GOOGLE_CLIENT_SECRET"),
    secret: secret(required(env, "BETTER_AUTH_SECRET"), "BETTER_AUTH_SECRET"),
    allowedGoogleEmail: required(env, "AUTH_ALLOWED_GOOGLE_EMAIL").toLowerCase(),
    allowedGoogleSubject: googleSubject(
      required(env, "AUTH_ALLOWED_GOOGLE_SUBJECT")
    )
  };
}

function secret(value: string, name: string): string {
  if (value.length < 32 || /\s/.test(value)) {
    throw new Error(`${name} must be at least 32 non-whitespace characters`);
  }
  return value;
}

function googleSubject(value: string): string {
  if (value.length > 255 || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new Error(
      "AUTH_ALLOWED_GOOGLE_SUBJECT must be a valid Google subject identifier"
    );
  }
  return value;
}

function bucketEnvironment(env: Environment, prefix: "TOOLS" | "ARTIFACT") {
  return {
    S3_BUCKET: required(env, `${prefix}_S3_BUCKET`),
    S3_ENDPOINT: required(env, `${prefix}_S3_ENDPOINT`),
    S3_REGION: required(env, `${prefix}_S3_REGION`),
    S3_ACCESS_KEY_ID: required(env, `${prefix}_S3_ACCESS_KEY_ID`),
    S3_SECRET_ACCESS_KEY: required(env, `${prefix}_S3_SECRET_ACCESS_KEY`),
    S3_FORCE_PATH_STYLE: env[`${prefix}_S3_FORCE_PATH_STYLE`]
  };
}

function required(env: Environment, name: string): string {
  const value = env[name]?.trim();
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

function positiveInteger(
  value: string | undefined,
  fallback: number,
  name: string
): number {
  const parsed = value === undefined ? fallback : Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new Error(`${name} must be a positive integer`);
  }
  return parsed;
}

function optionalBoolean(value: string | undefined, name: string): boolean {
  if (value === undefined || value === "") return false;
  if (value === "true") return true;
  if (value === "false") return false;
  throw new Error(`${name} must be either true or false`);
}
