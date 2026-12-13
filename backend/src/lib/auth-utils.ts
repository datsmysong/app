import {
  isAuthApiError,
  isAuthSessionMissingError,
  type SupabaseClient,
} from "@supabase/supabase-js";
import { FastifyReply, FastifyRequest } from "fastify";
import { AuthenticationError } from "./errors";
import "./fastifyDecorations";
import createClient from "./supabase";

/** Who is calling, once their access token has been checked by the auth provider. */
export type VerifiedUser = { accountId: string; profileId: string };

/**
 * Checks an access token with the auth provider and resolves the caller's
 * profile. Throws `AuthenticationError` when the token is missing, invalid or
 * expired, or when no profile belongs to its account.
 */
export type Authenticator = (
  accessToken: string | undefined
) => Promise<VerifiedUser>;

export function createAuthenticator(provider: {
  /** The account the token was issued for, or null when the token is not valid. */
  accountIdForToken: (accessToken: string) => Promise<string | null>;
  profileIdForAccount: (accountId: string) => Promise<string | null>;
}): Authenticator {
  return async (accessToken) => {
    if (!accessToken) throw new AuthenticationError();

    const accountId = await provider.accountIdForToken(accessToken);
    if (!accountId) throw new AuthenticationError();

    const profileId = await provider.profileIdForAccount(accountId);
    if (!profileId) throw new AuthenticationError();

    return { accountId, profileId };
  };
}

/**
 * Asks Supabase Auth whether the token is valid. `getUser(token)` checks it
 * server-side, unlike `getSession()`, which trusts whatever the caller stored.
 */
export function supabaseAccountIdForToken(
  client: SupabaseClient,
  { timeoutMs = 5000 }: { timeoutMs?: number } = {}
) {
  return async (accessToken: string) => {
    const { data, error } = await withTimeout(
      client.auth.getUser(accessToken),
      timeoutMs
    );
    if (data.user) return data.user.id;
    if (error && !isRejectedToken(error)) throw error;
    return null;
  };
}

class AuthProviderTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`The auth provider did not answer within ${timeoutMs} ms`);
    this.name = "AuthProviderTimeoutError";
  }
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number) {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new AuthProviderTimeoutError(timeoutMs)),
      timeoutMs
    );
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The codes Supabase Auth answers `GET /user` with when the token itself
 * proves nobody: unverifiable or expired, for a deleted or banned user, or not
 * a user's session token.
 */
const REJECTED_TOKEN_CODES = new Set([
  "bad_jwt",
  "user_not_found",
  "user_banned",
  "no_authorization",
]);

/**
 * The provider refused this token. Anything else, such as being unreachable,
 * throttling us or refusing our own service key, is a server failure: the
 * caller may well be signed in.
 */
function isRejectedToken(error: unknown) {
  // auth-js turns `session_not_found`, a session signed out elsewhere, into this.
  if (isAuthSessionMissingError(error)) return true;
  return isAuthApiError(error) && REJECTED_TOKEN_CODES.has(error.code ?? "");
}

export function bearerToken(authorization: string | undefined) {
  const match = authorization?.match(/^Bearer\s+(\S+)$/i);
  return match?.[1];
}

/**
 * Hook for the routes that need a signed-in caller, proven by an
 * `Authorization: Bearer` header. It runs at `preValidation`, after the rate
 * limit, so unauthenticated floods cannot reach the auth provider unchecked.
 */
export async function authenticateRequest(request: FastifyRequest) {
  request.verifiedUser = await request.server.authenticate(
    bearerToken(request.headers.authorization)
  );
}

/** The caller of a route guarded by `authenticateRequest`. */
export function caller(request: FastifyRequest): VerifiedUser {
  if (!request.verifiedUser) throw new AuthenticationError();
  return request.verifiedUser;
}

/**
 * The caller's profile id, from the Supabase session cookie. Only for the
 * OAuth callbacks a browser reaches by redirect, which cannot send a bearer
 * token. The token read from the cookie is still verified with the provider.
 */
export async function getCurrentUser(
  request: FastifyRequest,
  response: FastifyReply
): Promise<string> {
  const supabase = createClient({ request, response });
  const { data } = await supabase.auth.getSession();
  const user = await request.server.authenticate(data.session?.access_token);
  return user.profileId;
}
