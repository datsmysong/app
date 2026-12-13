import type { Href } from "expo-router";
import { Platform } from "react-native";

/**
 * A screen of the app, such as `/join/abc`, that a sign-in leads back to.
 * Only a path is accepted, never a URL, so it cannot lead out of the app,
 * nor back into the sign-in screens, which a signed-in person cannot use.
 */
export function appPath(raw: unknown): Href | null {
  if (typeof raw !== "string" || raw.length > 512) return null;
  if (/^\/auth(?:[/?]|$)/.test(raw)) return null;
  // Any path the router can try; an unknown one shows the not-found screen.
  return /^\/(?![/\\])[\w\-.~!$&'()*+,;=:@%/?]*$/.test(raw)
    ? (raw as Href)
    : null;
}

const STASH_KEY = "datsmysong.returnAfterSignIn";

/**
 * A web sign-in leaves the app for the provider's page and comes back on a
 * new page load: the screen to return to waits in this tab meanwhile.
 */
export function stashReturnPath(path: Href | null) {
  if (Platform.OS !== "web") return;
  try {
    if (path) sessionStorage.setItem(STASH_KEY, String(path));
    else sessionStorage.removeItem(STASH_KEY);
  } catch {
    // Storage blocked: the sign-in ends on the home screen.
  }
}

export function stashedReturnPath(): Href | null {
  if (Platform.OS !== "web") return null;
  try {
    return appPath(sessionStorage.getItem(STASH_KEY));
  } catch {
    return null;
  }
}

/** A screen of the sign-in flow, still leading back to `returnTo`. */
export const withReturnTo = (
  pathname: "/auth" | "/auth/login" | "/auth/register",
  returnTo: Href | null,
  params: Record<string, string> = {}
): Href => ({
  pathname,
  params: returnTo ? { ...params, returnTo: String(returnTo) } : params,
});
