export type SignInReason = "session_required" | "session_expired";

/** The one auth endpoint that is a page: the person returns to it after signing in for the Android app. */
export const NATIVE_APP_AUTHORIZE_PATH = "/api/auth/native-app/authorize";

export function safeReturnPath(value: unknown): string {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//")) {
    return "/";
  }
  try {
    const url = new URL(value, "https://return-path.invalid");
    if (url.origin !== "https://return-path.invalid" || url.pathname.startsWith("//")) {
      return "/";
    }
    if (url.pathname === "/sign-in" || url.pathname === "/app-review" || (url.pathname.startsWith("/api/auth") && url.pathname !== NATIVE_APP_AUTHORIZE_PATH)) {
      return "/";
    }
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return "/";
  }
}

export function signInLocation(
  returnTo: unknown,
  reason: SignInReason
): string {
  const search = new URLSearchParams({
    returnTo: safeReturnPath(returnTo),
    reason
  });
  return `/sign-in?${search}`;
}
