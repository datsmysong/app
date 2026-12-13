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

/** Route options for the sign-in and OAuth callback routes. */
export const authRouteOptions = {
  config: { rateLimit: authRateLimit },
};
