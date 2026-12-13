import type { FastifyReply } from "fastify";
import { backendUrl } from "./apiUrl";

/** The app's own URL scheme, registered by the native builds. */
const APP_SCHEME = "datsmysong:";

const isDevelopment = () => process.env.NODE_ENV === "development";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

function parse(raw: string | undefined): URL | null {
  if (!raw) return null;
  try {
    return new URL(raw);
  } catch {
    return null;
  }
}

/**
 * The path as the router matches it, which ignores duplicate and trailing
 * slashes: a client whose API address ends with `/` calls `//auth/callback`.
 */
const routedPath = (url: URL) =>
  url.pathname.replace(/\/{2,}/g, "/").replace(/(.)\/$/, "$1");

/**
 * Where a sign-in or an account link may send the person back to: the web
 * app (a page in the same browser) or the native app (a deep link the auth
 * session hands back to it). Development adds Expo Go and local servers.
 */
export type AppDestination =
  | { kind: "web"; url: URL }
  | { kind: "native"; url: URL };

export function appDestination(raw: string | undefined): AppDestination | null {
  const url = parse(raw);
  if (!url) return null;

  const frontend = parse(process.env.FRONTEND_URL);
  if (
    frontend &&
    url.protocol === frontend.protocol &&
    url.origin === frontend.origin
  ) {
    return { kind: "web", url };
  }
  if (url.protocol === APP_SCHEME) return { kind: "native", url };

  if (!isDevelopment()) return null;
  if (url.protocol === "exp:") return { kind: "native", url };
  if (url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname)) {
    return { kind: "web", url };
  }
  return null;
}

/**
 * A screen of the app, as a path such as `/join/abc`, that an email may lead
 * back to on the web app. Never a URL, so it cannot lead anywhere else.
 */
export function appPath(raw: string | undefined): string | null {
  if (!raw || raw.length > 512) return null;
  return /^\/(?![/\\])[\w\-.~!$&'()*+,;=:@%/?]*$/.test(raw) ? raw : null;
}

/**
 * The Supabase authorization page a sign-in starts on, when it will come back
 * through this API's `/auth/callback` to one of the app's destinations.
 * HTTPS only, except for a Supabase running on this machine.
 */
export function supabaseAuthorizeUrl(raw: string | undefined): URL | null {
  const url = parse(raw);
  const supabase = parse(process.env.SUPABASE_URL);
  if (!url || !supabase || url.origin !== supabase.origin) return null;
  if (url.protocol !== "https:" && !LOOPBACK_HOSTS.has(url.hostname)) {
    return null;
  }
  if (url.pathname !== "/auth/v1/authorize") return null;

  const callback = parse(url.searchParams.get("redirect_to") ?? undefined);
  if (!callback || routedPath(callback) !== "/auth/callback") return null;
  // A phone in development reaches the API by its LAN address, whatever
  // BACKEND_URL says.
  if (!isDevelopment() && callback.origin !== new URL(backendUrl()).origin) {
    return null;
  }
  if (!appDestination(callback.searchParams.get("redirect_url") ?? undefined)) {
    return null;
  }
  return url;
}

/**
 * Why a sign-in or an account link came back unfinished. The app words each
 * reason; nothing a provider says is passed on.
 */
export type Unfinished = "expired" | "cancelled" | "failed";

/** What a provider's `error` parameter means, among the reasons the app knows. */
export const declinedOrFailed = (error: string | undefined): Unfinished =>
  error === "access_denied" ? "cancelled" : "failed";

/**
 * Sends the person back to the destination their sign-in or link started
 * from, with the reason it did not finish under `flag`, so that they land on
 * a screen of the app that says what happened and what to do.
 */
export function returnUnfinished(
  reply: FastifyReply,
  destination: URL,
  flag: "sign_in_error" | "link_error",
  reason: Unfinished
) {
  const url = new URL(destination);
  url.hash = "";
  url.searchParams.set(flag, reason);
  return reply.redirect(url.href);
}
