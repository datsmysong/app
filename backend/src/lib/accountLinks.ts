import type { FastifyReply, FastifyRequest } from "fastify";
import { backendUrl } from "./apiUrl";
import type { AppDestination } from "./signInDestinations";
import type { LinkableService } from "./linkProviders";
import { OneTimeStore } from "./oneTimeStore";
import type { ServiceTokens } from "./store";

/**
 * Linking a streaming account goes: the signed-in app starts it, the provider
 * sends the browser back to a callback with `code` and `state`, and the
 * account is bound to the profile that started, never to whoever ends up on
 * the callback. Every start is kept here under its state, once.
 *
 * - Web: the start also leaves its state in a cookie of the browser that
 *   started, and only a callback carrying both binds, at once.
 * - Native: the app's cookies never reach the in-app browser, so the callback
 *   hands the app a one-time id that only the starting profile can complete
 *   with its bearer token.
 */
export type LinkStart = {
  service: LinkableService;
  profileId: string;
  codeVerifier: string;
  returnTo: string;
};

export type LinkFlow = { kind: AppDestination["kind"] } & LinkStart;

/** Tokens a native flow obtained, waiting for its app to complete it. */
export type PendingLink = {
  service: LinkableService;
  profileId: string;
  tokens: ServiceTokens;
};

/** Covers the provider's sign-in and consent screens. */
const START_TTL_MS = 10 * 60_000;
const PENDING_TTL_MS = 5 * 60_000;
export const LINK_CAPACITY = 1000;

export type AccountLinks = {
  starts: OneTimeStore<LinkFlow>;
  pending: OneTimeStore<PendingLink>;
};

export function createAccountLinks({
  now = Date.now,
}: { now?: () => number } = {}): AccountLinks {
  return {
    starts: new OneTimeStore({ ttlMs: START_TTL_MS, capacity: LINK_CAPACITY, now }),
    pending: new OneTimeStore({ ttlMs: PENDING_TTL_MS, capacity: LINK_CAPACITY, now }),
  };
}

/** One live link per profile and service: starting again replaces it. */
const linkSlot = (link: { profileId: string; service: LinkableService }) =>
  `${link.profileId} ${link.service}`;

const startScope = (kind: LinkFlow["kind"], service: LinkableService) =>
  `${kind} ${service}`;

/**
 * Over HTTPS, `__Host-` makes browsers refuse a copy of this cookie that
 * another host, such as a sibling subdomain, tries to set.
 */
export const linkCookieName = () =>
  backendUrl().startsWith("https:") ? "__Host-link_flow" : "link_flow";

const cookieOptions = () => ({
  // SoundCloud calls back on the root, and `__Host-` requires it.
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
  const state = request.server.accountLinks.starts.add(
    { kind: destination.kind, ...start },
    { scope: startScope(destination.kind, start.service), slot: linkSlot(start) }
  );
  if (destination.kind === "web") {
    reply.setCookie(linkCookieName(), state, {
      ...cookieOptions(),
      signed: true,
      maxAge: START_TTL_MS / 1000,
    });
  }
  return state;
}

function readLinkCookie(request: FastifyRequest): string | null {
  const raw = request.cookies[linkCookieName()];
  if (!raw) return null;
  const unsigned = request.unsignCookie(raw);
  return unsigned.valid ? unsigned.value : null;
}

/**
 * The flow a provider callback belongs to, or null when no flow of this
 * service started with this `state`, from this browser on web. A flow is used
 * up once found; a callback that misses leaves it in place.
 */
export function takeLinkFlow(
  request: FastifyRequest,
  reply: FastifyReply,
  service: LinkableService,
  state: string | undefined
): LinkFlow | null {
  const cookieState = readLinkCookie(request);
  if (request.cookies[linkCookieName()] !== undefined) {
    reply.clearCookie(linkCookieName(), cookieOptions());
  }
  if (!state) return null;
  const kind = cookieState === state ? "web" : "native";
  return request.server.accountLinks.starts.take(state, startScope(kind, service));
}

/** Keeps the tokens of a native link for its app, and returns the link's id. */
export function holdPendingLink(request: FastifyRequest, link: PendingLink) {
  return request.server.accountLinks.pending.add(link, {
    scope: link.profileId,
    slot: linkSlot(link),
  });
}

/**
 * The link `id` the caller's profile started, which is then used up. Another
 * profile misses as with an unknown id, and leaves it in place.
 */
export function takePendingLink(request: FastifyRequest, id: string, profileId: string) {
  return request.server.accountLinks.pending.take(id, profileId);
}
