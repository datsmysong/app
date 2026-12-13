import assert from "node:assert/strict";
import { before, test } from "node:test";
import fastifyCookie from "@fastify/cookie";
import { createServerClient } from "@supabase/ssr";
import fastify, { FastifyReply, FastifyRequest } from "fastify";
import { fastifyCookieMethods, readAuthCookies } from "./supabaseCookies";

const supabaseUrl = "https://projectref.supabase.co";
const sessionCookie = "sb-projectref-auth-token";
const verifierCookie = "sb-projectref-auth-token-code-verifier";

// @fastify/cookie loads its parser when registered.
before(async () => {
  await fastify().register(fastifyCookie).ready();
});

function fakeJwt(sub: string) {
  const part = (value: object) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${part({ alg: "HS256" })}.${part({ sub, exp: 4102444800 })}.sig`;
}

function tokenResponse(userMetadata: Record<string, string> = {}) {
  return {
    access_token: fakeJwt("user-id"),
    refresh_token: "refresh-token",
    token_type: "bearer",
    expires_in: 3600,
    expires_at: 4102444800,
    user: {
      id: "user-id",
      aud: "authenticated",
      app_metadata: { provider: "spotify" },
      user_metadata: userMetadata,
      created_at: "2024-01-01T00:00:00Z",
    },
  };
}

type SentCookie = { name: string; value: string; maxAge?: number };

// Runs a Supabase server client over the cookies @fastify/cookie would parse
// from `cookieHeader`, and returns what the client asked Fastify to set.
function clientFor(
  cookieHeader: string,
  fetchImpl: typeof fetch = () => Promise.reject(new Error("no network"))
) {
  const sent: SentCookie[] = [];
  const headers: Record<string, string> = {};
  const request = {
    cookies: fastifyCookie.parse(cookieHeader),
  } as unknown as FastifyRequest;
  const response = {
    cookie: (name: string, value: string, options: { maxAge?: number }) =>
      sent.push({ name, value, maxAge: options.maxAge }),
    header: (key: string, value: string) => (headers[key] = value),
  } as unknown as FastifyReply;
  const client = createServerClient(supabaseUrl, "anon-key", {
    cookieEncoding: "raw",
    cookies: fastifyCookieMethods({ request, response }),
    global: { fetch: fetchImpl },
  });
  return { client, sent, headers };
}

function tokenEndpoint(userMetadata?: Record<string, string>) {
  const verifiers: string[] = [];
  const fetchImpl = (async (_url: string, init?: RequestInit) => {
    verifiers.push(JSON.parse(String(init?.body)).code_verifier);
    return new Response(JSON.stringify(tokenResponse(userMetadata)), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  return { fetchImpl, verifiers };
}

// What the browser sends back for the cookies the server set.
function asCookieHeader(sent: SentCookie[]) {
  return sent
    .filter((cookie) => cookie.maxAge !== 0)
    .map((cookie) => `${cookie.name}=${cookie.value}`)
    .join("; ");
}

async function signIn(userMetadata?: Record<string, string>) {
  const { fetchImpl } = tokenEndpoint(userMetadata);
  const { client, sent } = clientFor(
    `${verifierCookie}=%220123abcd%22`,
    fetchImpl
  );
  const { data } = await client.auth.exchangeCodeForSession("code");
  assert.ok(data.session);
  return sent;
}

test("the bare verifier written by the auth redirection page signs in", async () => {
  const { fetchImpl, verifiers } = tokenEndpoint();
  const { client } = clientFor(`${verifierCookie}=0123abcd`, fetchImpl);

  const { data } = await client.auth.exchangeCodeForSession("code");

  assert.deepEqual(verifiers, ["0123abcd"]);
  assert.equal(data.session?.user.id, "user-id");
});

test("the JSON verifier written by supabase-js signs in", async () => {
  const { fetchImpl, verifiers } = tokenEndpoint();
  const { client } = clientFor(`${verifierCookie}=%220123abcd%22`, fetchImpl);

  const { data } = await client.auth.exchangeCodeForSession("code");

  assert.deepEqual(verifiers, ["0123abcd"]);
  assert.equal(data.session?.user.id, "user-id");
});

test("signing in clears the verifier cookie", async () => {
  const sent = await signIn();

  const verifier = sent.find((cookie) => cookie.name === verifierCookie);
  assert.equal(verifier?.maxAge, 0);
});

test("responses that set the session are kept out of caches", async () => {
  const { fetchImpl } = tokenEndpoint();
  const { client, headers } = clientFor(
    `${verifierCookie}=%220123abcd%22`,
    fetchImpl
  );

  await client.auth.exchangeCodeForSession("code");

  assert.match(headers["Cache-Control"] ?? "", /no-store/);
});

test("a session cookie round-trips", async () => {
  const sent = await signIn();
  assert.ok(sent.some((cookie) => cookie.name === sessionCookie));

  const { client } = clientFor(asCookieHeader(sent));
  const { data } = await client.auth.getSession();

  assert.equal(data.session?.refresh_token, "refresh-token");
});

test("a session cookie split into chunks round-trips", async () => {
  const sent = await signIn({ bio: "x".repeat(5000) });
  const names = sent
    .filter((cookie) => cookie.maxAge !== 0)
    .map((cookie) => cookie.name);
  assert.ok(names.includes(`${sessionCookie}.0`));
  assert.ok(names.includes(`${sessionCookie}.1`));

  const { client } = clientFor(asCookieHeader(sent));
  const { data } = await client.auth.getSession();

  assert.equal(data.session?.user.user_metadata.bio, "x".repeat(5000));
});

test("an unrelated cookie that is not valid URI encoding is ignored", async () => {
  const sent = await signIn();

  const { client } = clientFor(`theme=100%; ${asCookieHeader(sent)}`);
  const { data } = await client.auth.getSession();

  assert.equal(data.session?.refresh_token, "refresh-token");
});

test("cookie values are decoded once more, as before", () => {
  assert.deepEqual(readAuthCookies({ name: "a%20b", theme: "100%" }), [
    { name: "name", value: "a b" },
    { name: "theme", value: "100%" },
  ]);
});

test("a sign-in on the API reads its verifier and nothing else", async () => {
  const { verifierOnlyCookieMethods } = await import("./supabaseCookies");
  const previous = process.env.SUPABASE_URL;
  process.env.SUPABASE_URL = supabaseUrl;
  try {
    const { fetchImpl, verifiers } = tokenEndpoint();
    const cookies = fastifyCookie.parse(
      `${verifierCookie}=0123abcd; ${sessionCookie}=old-session; theme=dark`
    );
    const methods = verifierOnlyCookieMethods(cookies);
    const client = createServerClient(supabaseUrl, "anon-key", {
      cookieEncoding: "raw",
      cookies: methods,
      global: { fetch: fetchImpl },
    });

    const { data } = await client.auth.exchangeCodeForSession("code");

    assert.deepEqual(verifiers, ["0123abcd"]);
    assert.equal(data.session?.user.id, "user-id");
    assert.deepEqual(await methods.getAll(), [
      { name: verifierCookie, value: "\"0123abcd\"" },
    ]);
  } finally {
    process.env.SUPABASE_URL = previous;
  }
});
