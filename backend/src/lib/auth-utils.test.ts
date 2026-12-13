import assert from "node:assert/strict";
import { test } from "node:test";
import { AuthApiError, AuthRetryableFetchError } from "@supabase/supabase-js";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  bearerToken,
  createAuthenticator,
  supabaseAccountIdForToken,
} from "./auth-utils";
import { AuthenticationError } from "./errors";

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
