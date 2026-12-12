import { createServerClient } from "@supabase/ssr";
import { Database } from "commons/database-types";
import { FastifyReply, FastifyRequest } from "fastify";

export default function createClient(context: {
  request: FastifyRequest;
  response: FastifyReply;
}) {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_ANON_KEY) {
    throw new Error(
      "Missing SUPABASE_URL or SUPABASE_ANON_KEY environment variable"
    );
  }

  return createServerClient<Database>(
    process.env.SUPABASE_URL,
    process.env.SUPABASE_ANON_KEY,
    {
      // The auth redirection page writes the PKCE code verifier unencoded, and
      // sessions have always been stored unencoded too.
      cookieEncoding: "raw",
      cookies: {
        getAll: () =>
          Object.entries(context.request.cookies).map(([name, value]) => ({
            name,
            value: decodeURIComponent(value ?? ""),
          })),
        setAll: (cookiesToSet) => {
          if (!context.response) return;
          for (const { name, value, options } of cookiesToSet) {
            context.response.cookie(name, encodeURIComponent(value), {
              ...options,
              sameSite: "lax",
              httpOnly: true,
            });
          }
        },
      },
    }
  );
}
