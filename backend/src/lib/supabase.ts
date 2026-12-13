import { createServerClient, type CookieMethodsServer } from "@supabase/ssr";
import { Database } from "commons/database-types";

/** A Supabase client acting as the visitor, over the cookies it is given. */
export default function createClient(cookies: CookieMethodsServer) {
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
      cookies,
    }
  );
}
