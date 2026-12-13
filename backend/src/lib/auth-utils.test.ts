import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AuthApiError,
  AuthRetryableFetchError,
  AuthSessionMissingError,
  createClient,
} from "@supabase/supabase-js";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  bearerToken,
  createAuthenticator,
  limitRejectedTokens,
  supabaseAccountIdForToken,
} from "./auth-utils";
import { AuthenticationError, TooManyRequestsError } from "./errors";

test("reads the token of a bearer Authorization header only", () => {
  assert.equal(bearerToken("Bearer abc.def.ghi"), "abc.def.ghi");
  assert.equal(bearerToken("bearer abc"), "abc");
  assert.equal(bearerToken("Basic abc"), undefined);
  assert.equal(bearerToken("Bearer "), undefined);
  assert.equal(bearerToken(undefined), undefined);
});

test("the authenticator", async (t) => {
  const authenticate = createAuthenticator({
    accountIdForToken: async (token) => (token === "valid" ? "account" : null),
    profileIdForAccount: async (account) =>
      account === "account" ? "profile" : null,
  });

  await t.test("returns who a valid token belongs to", async () => {
    assert.deepEqual(await authenticate("valid"), {
      accountId: "account",
      profileId: "profile",
    });
  });

  await t.test("refuses a missing or rejected token", async () => {
    await assert.rejects(authenticate(undefined), AuthenticationError);
    await assert.rejects(authenticate("forged"), AuthenticationError);
  });

  await t.test("refuses an account without a profile", async () => {
    const withoutProfile = createAuthenticator({
      accountIdForToken: async () => "account",
      profileIdForAccount: async () => null,
    });
    await assert.rejects(withoutProfile("valid"), AuthenticationError);
  });
});

function supabaseAnswering(result: { user: { id: string } | null; error: Error | null }) {
  const calls: string[] = [];
  const client = {
    auth: {
      getUser: async (token: string) => {
        calls.push(token);
        return { data: { user: result.user }, error: result.error };
      },
    },
  } as unknown as SupabaseClient;
  return { verify: supabaseAccountIdForToken(client), calls };
}

test("Supabase checks the token it is given", async () => {
  const { verify, calls } = supabaseAnswering({ user: { id: "account" }, error: null });
  assert.equal(await verify("token"), "account");
  assert.deepEqual(calls, ["token"]);
});

test("a token Supabase rejects proves nobody", async () => {
  const { verify } = supabaseAnswering({
    user: null,
    error: new AuthApiError("invalid JWT", 403, "bad_jwt"),
  });
  assert.equal(await verify("token"), null);
});

test("a throttled Supabase is a server error, not a sign-out", async () => {
  const { verify } = supabaseAnswering({
    user: null,
    error: new AuthApiError("Request rate limit reached", 429, "over_request_rate_limit"),
  });
  await assert.rejects(verify("token"), AuthApiError);
});

test("an unreachable Supabase is a server error, not a sign-out", async () => {
  const { verify } = supabaseAnswering({
    user: null,
    error: new AuthRetryableFetchError("fetch failed", 0),
  });
  await assert.rejects(verify("token"), AuthRetryableFetchError);
});

test("a token for a deleted user proves nobody", async () => {
  const { verify } = supabaseAnswering({
    user: null,
    error: new AuthApiError("User from sub claim in JWT does not exist", 403, "user_not_found"),
  });
  assert.equal(await verify("token"), null);
});

test("a session signed out elsewhere proves nobody", async () => {
  const { verify } = supabaseAnswering({
    user: null,
    error: new AuthSessionMissingError(),
  });
  assert.equal(await verify("token"), null);
});

test("a session signed out elsewhere proves nobody, through the real auth client", async () => {
  // Supabase Auth's answer for a JWT whose session no longer exists.
  const fetch = (async () =>
    new Response(
      JSON.stringify({
        code: "session_not_found",
        message: "Session from session_id claim in JWT does not exist",
      }),
      {
        status: 403,
        headers: {
          "content-type": "application/json",
          "x-supabase-api-version": "2024-01-01",
        },
      }
    )) as typeof globalThis.fetch;
  const client = createClient("http://127.0.0.1:9", "service-role", {
    global: { fetch },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  assert.equal(await supabaseAccountIdForToken(client)("token"), null);
});

test("Supabase refusing our own key is a server error, not a sign-out", async () => {
  const { verify } = supabaseAnswering({
    user: null,
    error: new AuthApiError("Invalid API key", 401, undefined),
  });
  await assert.rejects(verify("token"), AuthApiError);
});

test("a Supabase that does not answer is a server error, in bounded time", async () => {
  const client = {
    auth: { getUser: () => new Promise(() => {}) },
  } as unknown as SupabaseClient;
  const verify = supabaseAccountIdForToken(client, { timeoutMs: 20 });
  await assert.rejects(verify("token"), /did not answer within 20 ms/);
});

test("rejected tokens", async (t) => {
  let now = 0;
  let providerCalls = 0;
  const authenticate = limitRejectedTokens(
    async (token) => {
      providerCalls++;
      if (token !== "valid") throw new AuthenticationError();
      return { accountId: "account", profileId: "profile" };
    },
    { max: 3, windowMs: 60_000, now: () => now }
  );

  await t.test("a missing token never reaches the provider", async () => {
    await assert.rejects(authenticate(undefined, "visitor"), AuthenticationError);
    assert.equal(providerCalls, 0);
  });

  await t.test("cut a visitor off once they reach the limit", async () => {
    for (let i = 0; i < 3; i++) {
      await assert.rejects(authenticate("forged", "guesser"), AuthenticationError);
    }
    await assert.rejects(authenticate("valid", "guesser"), TooManyRequestsError);
    assert.equal(providerCalls, 3);
  });

  await t.test("leave other visitors alone", async () => {
    assert.equal((await authenticate("valid", "neighbour")).profileId, "profile");
  });

  await t.test("are forgotten once the window has passed", async () => {
    now = 60_000;
    assert.equal((await authenticate("valid", "guesser")).profileId, "profile");
  });
});

test("parallel guesses cannot outrun the rejected-token limit", async () => {
  let providerCalls = 0;
  const authenticate = limitRejectedTokens(
    async () => {
      providerCalls++;
      await new Promise((resolve) => setTimeout(resolve, 10));
      throw new AuthenticationError();
    },
    { max: 3, windowMs: 60_000 }
  );

  const outcomes = await Promise.allSettled(
    Array.from({ length: 20 }, () => authenticate("forged", "guesser"))
  );

  assert.equal(providerCalls, 3);
  const refusals = outcomes.map((outcome) =>
    outcome.status === "rejected" ? outcome.reason.constructor : null
  );
  assert.equal(refusals.filter((error) => error === AuthenticationError).length, 3);
  assert.equal(refusals.filter((error) => error === TooManyRequestsError).length, 17);
});
