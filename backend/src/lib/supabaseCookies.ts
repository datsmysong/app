import type { CookieMethodsServer } from "@supabase/ssr";
import type { FastifyReply, FastifyRequest } from "fastify";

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

export function fastifyCookieMethods(context: {
  request: FastifyRequest;
  response: FastifyReply;
}): CookieMethodsServer {
  return {
    getAll: () => readAuthCookies(context.request.cookies),
    setAll: (cookiesToSet, headers) => {
      if (!context.response) return;
      // Keeps responses that carry session cookies out of shared caches.
      for (const [key, value] of Object.entries(headers)) {
        context.response.header(key, value);
      }
      for (const { name, value, options } of cookiesToSet) {
        context.response.cookie(name, encodeURIComponent(value), {
          ...options,
          sameSite: "lax",
          httpOnly: true,
        });
      }
    },
  };
}
