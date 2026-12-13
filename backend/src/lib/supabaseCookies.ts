import type { CookieMethodsServer } from "@supabase/ssr";
import type { FastifyReply, FastifyRequest } from "fastify";
import { backendUrl } from "./apiUrl";

// Kept from the pre-0.12 adapter, which decoded each value once more on top of
// @fastify/cookie. A value that is not valid URI encoding is passed through
// as is: one unrelated cookie such as `theme=100%` must not break auth.
function decode(value: string) {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

// auth-js parses every stored value as JSON and treats anything else as
// missing, but the auth redirection page and the Expo app write the PKCE code
// verifier as a bare string.
function asJsonString(value: string) {
  try {
    if (typeof JSON.parse(value) === "string") return value;
  } catch {
    // A bare verifier is not JSON.
  }
  return JSON.stringify(value);
}

export function readAuthCookies(
  cookies: Record<string, string | undefined>
): { name: string; value: string }[] {
  return Object.entries(cookies).map(([name, rawValue]) => {
    const value = decode(rawValue ?? "");
    return {
      name,
      value: name.endsWith("-code-verifier") ? asJsonString(value) : value,
    };
  });
}

/** The cookies supabase-js names after the project: `sb-<project ref>-auth-token…`. */
export function authCookiePrefix() {
  const supabaseUrl = process.env.SUPABASE_URL;
  if (!supabaseUrl) throw new Error("Missing SUPABASE_URL");
  return `sb-${new URL(supabaseUrl).hostname.split(".")[0]}-auth-token`;
}

export const verifierCookieName = () => `${authCookiePrefix()}-code-verifier`;

/**
 * Lets a sign-in read its PKCE verifier and nothing else, and keep nothing:
 * the session goes to the app, never into a cookie on the API.
 */
export function verifierOnlyCookieMethods(
  cookies: Record<string, string | undefined>
): CookieMethodsServer {
  const name = verifierCookieName();
  return {
    getAll: () =>
      readAuthCookies(cookies).filter((cookie) => cookie.name === name),
    setAll: () => {},
  };
}

/** The providers the app signs in with. */
const signInProviders = ["google", "spotify"] as const;
export type SignInProvider = (typeof signInProviders)[number];

const asSignInProvider = (value: string | null | undefined) =>
  signInProviders.find((provider) => provider === value) ?? null;

/**
 * The provider a sign-in went through. Supabase's session only names the one
 * the account was created with, so `/auth/redirection` keeps it, from the
 * authorization URL it checked, next to the verifier.
 */
export const signInProviderCookieName = "sign_in_provider";

const signInProviderCookie = () => ({
  path: "/auth/callback",
  httpOnly: true,
  sameSite: "lax" as const,
  secure: backendUrl().startsWith("https:"),
});

export function keepSignInProvider(reply: FastifyReply, raw: string | null) {
  const provider = asSignInProvider(raw);
  if (!provider) return;
  reply.setCookie(signInProviderCookieName, provider, {
    ...signInProviderCookie(),
    maxAge: 600,
  });
}

export const signInProvider = (request: FastifyRequest) =>
  asSignInProvider(request.cookies[signInProviderCookieName]);

/**
 * Removes what a sign-in kept, which works once, and the session cookies
 * earlier versions of the API kept, which nothing reads any more.
 */
export function clearAuthCookies(request: FastifyRequest, reply: FastifyReply) {
  const prefix = authCookiePrefix();
  for (const name of Object.keys(request.cookies)) {
    if (name === signInProviderCookieName) {
      reply.clearCookie(name, signInProviderCookie());
    }
    if (!name.startsWith(prefix)) continue;
    reply.clearCookie(name, { path: "/" });
    if (name === verifierCookieName()) {
      reply.clearCookie(name, { path: "/auth/callback" });
    }
  }
}
