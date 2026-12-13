import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import fastifyCookie from "@fastify/cookie";
import { createServerClient } from "@supabase/ssr";
import fastify from "fastify";
import { readAuthCookies, verifierOnlyCookieMethods } from "./supabaseCookies";

const supabaseUrl = "https://projectref.supabase.co";
const sessionCookie = "sb-projectref-auth-token";
const verifierCookie = "sb-projectref-auth-token-code-verifier";

const previousSupabaseUrl = process.env.SUPABASE_URL;
// @fastify/cookie loads its parser when registered.
before(async () => {
  process.env.SUPABASE_URL = supabaseUrl;
  await fastify().register(fastifyCookie).ready();
});
after(() => {
  process.env.SUPABASE_URL = previousSupabaseUrl;
});

function fakeJwt(sub: string) {
  const part = (value: object) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${part({ alg: "HS256" })}.${part({ sub, exp: 4102444800 })}.sig`;
}

function tokenEndpoint() {
  const verifiers: string[] = [];
  const fetchImpl = (async (_url: string, init?: RequestInit) => {
    verifiers.push(JSON.parse(String(init?.body)).code_verifier);
    return new Response(
      JSON.stringify({
        access_token: fakeJwt("user-id"),
        refresh_token: "refresh-token",
        token_type: "bearer",
        expires_in: 3600,
        expires_at: 4102444800,
        user: {
          id: "user-id",
          aud: "authenticated",
          app_metadata: { provider: "spotify" },
          user_metadata: {},
          created_at: "2024-01-01T00:00:00Z",
        },
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  }) as typeof fetch;
  return { fetchImpl, verifiers };
}

// Signs in with the cookies @fastify/cookie would parse from `cookieHeader`.
async function signIn(cookieHeader: string) {
  const { fetchImpl, verifiers } = tokenEndpoint();
  const methods = verifierOnlyCookieMethods(fastifyCookie.parse(cookieHeader));
  const client = createServerClient(supabaseUrl, "anon-key", {
    cookieEncoding: "raw",
    cookies: methods,
    global: { fetch: fetchImpl },
  });
  const { data } = await client.auth.exchangeCodeForSession("code");
  return { data, verifiers, methods };
}

test("the bare verifier written by the auth redirection page signs in", async () => {
  const { data, verifiers } = await signIn(`${verifierCookie}=0123abcd`);
  assert.deepEqual(verifiers, ["0123abcd"]);
  assert.equal(data.session?.user.id, "user-id");
});

test("the JSON verifier written by supabase-js signs in", async () => {
  const { data, verifiers } = await signIn(`${verifierCookie}=%220123abcd%22`);
  assert.deepEqual(verifiers, ["0123abcd"]);
  assert.equal(data.session?.user.id, "user-id");
});

test("cookie values are decoded once more, as before", () => {
  assert.deepEqual(readAuthCookies({ name: "a%20b", theme: "100%" }), [
    { name: "name", value: "a b" },
    { name: "theme", value: "100%" },
  ]);
});

test("a sign-in on the API reads its verifier and nothing else", async () => {
  const { data, verifiers, methods } = await signIn(
    `${verifierCookie}=0123abcd; ${sessionCookie}=old-session; theme=100%`
  );
  assert.deepEqual(verifiers, ["0123abcd"]);
  assert.equal(data.session?.user.id, "user-id");
  assert.deepEqual(await methods.getAll(), [
    { name: verifierCookie, value: "\"0123abcd\"" },
  ]);
});
