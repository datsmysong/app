import type { FastifyHelmetOptions } from "@fastify/helmet";
import type { FastifyRequest } from "fastify";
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
 * The OAuth pages run inline scripts and close or leave their popup, so they
 * allow inline code and keep their opener. They still cannot be framed.
 */
export const authPageHelmet = {
  contentSecurityPolicy: {
    useDefaults: false,
    directives: {
      defaultSrc: ["'none'"],
      scriptSrc: ["'unsafe-inline'"],
      styleSrc: ["'unsafe-inline'", "https://fonts.googleapis.com"],
      fontSrc: ["https://fonts.gstatic.com"],
      frameAncestors: ["'none'"],
      baseUri: ["'none'"],
      formAction: ["'none'"],
    },
  },
  crossOriginOpenerPolicy: false,
} satisfies FastifyHelmetOptions;

/** Route options for the sign-in and OAuth callback routes. */
export const authRouteOptions = {
  config: { rateLimit: signInRateLimit },
  helmet: authPageHelmet,
};
