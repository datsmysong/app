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

/** Redirects to an address that carries a session or a link id, which no cache may keep. */
export const redirectCarryingSecret = (reply: FastifyReply, url: string) =>
  reply.header("cache-control", "private, no-store").redirect(url);
