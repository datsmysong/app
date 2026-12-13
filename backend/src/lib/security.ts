import type { FastifyHelmetOptions } from "@fastify/helmet";
import type { FastifyReply, FastifyRequest } from "fastify";
import { caller } from "./auth-utils";
import { visitorKey } from "./clientIp";

// Sized for a party: every guest may share one Wi-Fi or carrier NAT, so one
// address can be dozens of people. The app makes one or two calls per screen
// it opens and never polls; its live room traffic goes through socket.io.

/** Every route, per visitor, unless its own `config.rateLimit` says otherwise. */
export const visitorRateLimit = {
  max: 300,
  timeWindow: "1 minute",
  keyGenerator: visitorKey,
};

/** Sign-in and account routes, which are worth guessing at: per visitor and route. */
export const signInRateLimit = { max: 60, timeWindow: "1 minute" };

/** Signed-in routes, per user, on top of the visitor's limit. */
export const userRateLimit = {
  max: 120,
  timeWindow: "1 minute",
  keyGenerator: (request: FastifyRequest) => caller(request).profileId,
};

/** Tokens the auth provider rejected, per visitor, before it is asked no more. */
export const rejectedTokenLimit = { max: 30, windowMs: 60_000 };

/** The API answers JSON: nothing it returns may load anything or be framed. */
export const apiHelmet: FastifyHelmetOptions = {
  contentSecurityPolicy: {
    useDefaults: false,
    directives: {
      defaultSrc: ["'none'"],
      frameAncestors: ["'none'"],
      baseUri: ["'none'"],
      formAction: ["'none'"],
    },
  },
  // The web app is on the same site (datsmysong.app), another origin.
  crossOriginResourcePolicy: { policy: "same-site" },
};

/**
 * The sign-in popup and its redirects keep their opener, which the app's
 * browser session watches.
 */
const signInPopupHelmet = {
  crossOriginOpenerPolicy: false,
} satisfies FastifyHelmetOptions;

/** Sign-in routes that answer JSON or redirect: the API's strict policy. */
export const signInRouteOptions = {
  config: { rateLimit: signInRateLimit },
  helmet: signInPopupHelmet,
};

/**
 * Proxies that rewrite HTML, like Cloudflare's Rocket Loader and Fonts, add
 * scripts and fonts that a page's own policy then blocks, and the page stops
 * working. `no-transform` tells every proxy to pass HTML on as it is.
 */
export async function keepHtmlUntransformed(
  _request: FastifyRequest,
  reply: FastifyReply,
  payload: unknown
) {
  if (!String(reply.getHeader("content-type")).startsWith("text/html")) {
    return payload;
  }
  const cacheControl = reply.getHeader("cache-control");
  reply.header(
    "cache-control",
    cacheControl ? `${cacheControl}, no-transform` : "no-transform"
  );
  return payload;
}

/** Redirects to an address that carries a session or a link id, which no cache may keep. */
export const redirectCarryingSecret = (reply: FastifyReply, url: string) =>
  reply.header("cache-control", "private, no-store").redirect(url);

/**
 * socket.io handshakes per visitor. Fastify's hooks never see them, and each
 * one opens a connection the server keeps until it closes or times out.
 */
export const socketHandshakeLimit = { max: 120, windowMs: 60_000 };

/**
 * Room joins per visitor. One connection can join many times, and each join
 * asks the auth provider and the database who is calling.
 */
export const roomJoinLimit = { max: 120, windowMs: 60_000 };

/**
 * Events per member of a room, across their sockets: a burst of 30, then 5 a
 * second. Answers the server asked the host's player for are free, and search
 * is debounced, so only a misbehaving client runs out, and it is disconnected.
 */
export const socketEventBudget = { burst: 30, perSecond: 5 };

export type WindowedLimit = { max: number; windowMs: number };

/**
 * Counts hits per key in one fixed window shared by every key, so memory only
 * holds the current window's visitors and needs no timer.
 */
export function fixedWindowLimiter(
  { max, windowMs }: WindowedLimit,
  now: () => number = Date.now
) {
  let windowStart = now();
  let hits = new Map<string, number>();
  return (key: string): { allowed: true } | { allowed: false; retryAfterSeconds: number } => {
    if (now() - windowStart >= windowMs) {
      windowStart = now();
      hits = new Map();
    }
    const count = (hits.get(key) ?? 0) + 1;
    hits.set(key, count);
    if (count <= max) return { allowed: true };
    const retryAfterMs = windowStart + windowMs - now();
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil(retryAfterMs / 1000)),
    };
  };
}

/**
 * A token bucket: `take()` spends one token and says whether one was left.
 * Tokens come back at `perSecond`, up to `burst`.
 */
export function tokenBucket(
  { burst, perSecond }: { burst: number; perSecond: number },
  now: () => number = Date.now
) {
  let tokens = burst;
  let refilledAt = now();
  return {
    take() {
      const elapsedSeconds = (now() - refilledAt) / 1000;
      tokens = Math.min(burst, tokens + elapsedSeconds * perSecond);
      refilledAt = now();
      if (tokens < 1) return false;
      tokens -= 1;
      return true;
    },
  };
}
