import type { FastifyHelmetOptions } from "@fastify/helmet";
import type { FastifyRequest } from "fastify";
import { clientIp } from "./clientIp";

/** Every route, unless its own `config.rateLimit` says otherwise. */
export const defaultRateLimit = {
  max: 50,
  timeWindow: "1 minute",
  keyGenerator: (request: FastifyRequest) => clientIp(request),
};

/** Sign-in and account routes, which are worth guessing at. */
export const authRateLimit = { max: 10, timeWindow: "1 minute" };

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
  config: { rateLimit: authRateLimit },
  helmet: authPageHelmet,
};
