import type { FastifyReply, FastifyRequest } from "fastify";
import { backendUrl } from "./apiUrl";
import type { AppDestination } from "./signInDestinations";
import type { LinkableService } from "./linkProviders";
import { OneTimeStore, randomToken } from "./oneTimeStore";
import type { ServiceTokens } from "./store";

/**
 * Linking a streaming account goes: the signed-in app starts it, the provider
 * sends the browser back to a callback with `code` and `state`, and the
 * account is bound to the profile that started, never to whoever ends up on
 * the callback.
 *
 * - Web: the start sets a signed cookie in the browser that will reach the
 *   callback, so the callback binds at once.
 * - Native: the app's cookies never reach the in-app browser, so the start is
 *   kept here by its state, and the callback hands the app a one-time id that
 *   only the starting profile can complete with its bearer token.
 */
export type LinkStart = {
  service: LinkableService;
  profileId: string;
  codeVerifier: string;
  returnTo: string;
};

export type LinkFlow =
  | ({ kind: "web" } & LinkStart)
  | ({ kind: "native" } & LinkStart);

/** Tokens a native flow obtained, waiting for its app to complete it. */
export type PendingLink = {
  service: LinkableService;
  profileId: string;
  tokens: ServiceTokens;
};

/** Covers the provider's sign-in and consent screens. */
const START_TTL_MS = 10 * 60_000;
const PENDING_TTL_MS = 5 * 60_000;
const CAPACITY = 1000;

export type AccountLinks = {
  nativeStarts: OneTimeStore<LinkStart>;
  pending: OneTimeStore<PendingLink>;
  now: () => number;
};

export function createAccountLinks({
  now = Date.now,
}: { now?: () => number } = {}): AccountLinks {
  return {
    nativeStarts: new OneTimeStore({ ttlMs: START_TTL_MS, capacity: CAPACITY, now }),
    pending: new OneTimeStore({ ttlMs: PENDING_TTL_MS, capacity: CAPACITY, now }),
    now,
  };
}

const WEB_FLOW_COOKIE = "link_flow";

type WebFlowCookie = LinkStart & { state: string; expiresAt: number };

const cookieOptions = () => ({
  // SoundCloud calls back on the root.
  path: "/",
  httpOnly: true,
  // Sent on the provider's top-level redirect back to the callback.
  sameSite: "lax" as const,
  secure: backendUrl().startsWith("https:"),
});

/** Starts a link and returns the `state` to send to the provider. */
export function startLink(
  request: FastifyRequest,
  reply: FastifyReply,
  start: LinkStart,
  destination: AppDestination
): string {
  const links = request.server.accountLinks;
  if (destination.kind === "native") return links.nativeStarts.add(start);

  const state = randomToken();
  const cookie: WebFlowCookie = {
    ...start,
    state,
    expiresAt: links.now() + START_TTL_MS,
  };
  reply.setCookie(WEB_FLOW_COOKIE, JSON.stringify(cookie), {
    ...cookieOptions(),
    signed: true,
    maxAge: START_TTL_MS / 1000,
  });
  return state;
}

function readWebFlowCookie(request: FastifyRequest): WebFlowCookie | null {
  const raw = request.cookies[WEB_FLOW_COOKIE];
  if (!raw) return null;
  const unsigned = request.unsignCookie(raw);
  if (!unsigned.valid || unsigned.value === null) return null;
  try {
    return JSON.parse(unsigned.value) as WebFlowCookie;
  } catch {
    return null;
  }
}

/**
 * The flow a provider callback belongs to, or null when no flow of this
 * service started with this `state`. Either way the flow is used up.
 */
export function takeLinkFlow(
  request: FastifyRequest,
  reply: FastifyReply,
  service: LinkableService,
  state: string | undefined
): LinkFlow | null {
  const links = request.server.accountLinks;
  const web = readWebFlowCookie(request);
  if (request.cookies[WEB_FLOW_COOKIE] !== undefined) {
    reply.clearCookie(WEB_FLOW_COOKIE, cookieOptions());
  }
  if (!state) return null;

  if (
    web &&
    web.state === state &&
    web.service === service &&
    web.expiresAt > links.now()
  ) {
    return {
      kind: "web",
      service: web.service,
      profileId: web.profileId,
      codeVerifier: web.codeVerifier,
      returnTo: web.returnTo,
    };
  }

  const native = links.nativeStarts.take(state);
  if (native && native.service === service) return { kind: "native", ...native };
  return null;
}
