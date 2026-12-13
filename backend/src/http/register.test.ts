import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { fakeNetwork, json, SUPABASE } from "../testing/fakeNetwork";
import { testApp } from "../testing/fakes";

// ─── /auth/register ──────────────────────────────────────────────────────────

const signUpUrl = `${SUPABASE}/auth/v1/signup`;

function supabaseSignUp(
  t: TestContext,
  existing: string[] = [],
  {
    confirmEmail = true,
    // Supabase hides a taken address only when phone confirmation is on too.
    confirmPhone = true,
  } = {}
) {
  return fakeNetwork(t, {
    [`${SUPABASE}/auth/v1/settings`]: () =>
      json({ disable_signup: false, mailer_autoconfirm: !confirmEmail }),
    [signUpUrl]: ({ body }) => {
      const { email } = JSON.parse(body);
      if ((!confirmEmail || !confirmPhone) && existing.includes(email)) {
        return json({ error_code: "user_already_exists", msg: "User already registered" }, 422);
      }
      // With confirmation on, Supabase hides an existing address behind a
      // made-up user without identities.
      const user = {
        id: `account-of-${email}`,
        aud: "authenticated",
        email,
        identities: existing.includes(email) ? [] : [{ id: "identity" }],
        created_at: "2026-01-01T00:00:00Z",
        app_metadata: {},
        user_metadata: {},
      };
      if (confirmEmail) return json(user);
      // With it off, the new account is signed in at once.
      return json({
        access_token: "access",
        refresh_token: "refresh",
        token_type: "bearer",
        expires_in: 3600,
        expires_at: 4102444800,
        user,
      });
    },
  });
}

const register = (app: ReturnType<typeof testApp>["app"], payload: object) =>
  app.inject({ method: "POST", url: "/auth/register", payload });

const newPerson = {
  email: "carol@example.com",
  password: "a-long-password",
  username: "carol",
  displayName: "",
};

test("a taken username creates no account", async (t) => {
  const sent = supabaseSignUp(t);
  const { app, calls } = testApp();
  const response = await register(app, { ...newPerson, username: "alice" });
  assert.equal(response.statusCode, 409);
  assert.deepEqual(sent, []);
  assert.deepEqual(calls.createProfile, []);
});

test("signing up says the same whether or not the email has an account", async (t) => {
  supabaseSignUp(t, ["taken@example.com"]);
  const { app, calls } = testApp();
  const fresh = await register(app, newPerson);
  const taken = await register(app, { ...newPerson, email: "taken@example.com", username: "dave" });

  assert.equal(fresh.statusCode, 200);
  assert.equal(taken.statusCode, fresh.statusCode);
  assert.equal(taken.body, fresh.body);
  assert.equal(fresh.json().next, "confirm-email");
  assert.deepEqual(calls.createProfile, [
    { accountId: "account-of-carol@example.com", nickname: "carol", username: "carol" },
  ]);
});

test("signing up says the same even with email confirmation off", async (t) => {
  supabaseSignUp(t, ["taken@example.com"], { confirmEmail: false });
  const { app } = testApp();
  const fresh = await register(app, newPerson);
  const taken = await register(app, { ...newPerson, email: "taken@example.com", username: "dave" });
  assert.equal(taken.statusCode, fresh.statusCode);
  assert.equal(taken.body, fresh.body);
  // Nobody has an email to check: the app tells them to sign in instead.
  assert.equal(fresh.json().next, "sign-in");
});

test("signing up says the same when Supabase gives a taken address away", async (t) => {
  supabaseSignUp(t, ["taken@example.com"], { confirmPhone: false });
  const { app } = testApp();
  const fresh = await register(app, newPerson);
  const taken = await register(app, { ...newPerson, email: "taken@example.com", username: "dave" });
  assert.equal(taken.body, fresh.body);
  assert.equal(fresh.json().next, "confirm-email");
});

test("signing up asks to confirm the email when Supabase's settings cannot be read", async (t) => {
  fakeNetwork(t, {
    [`${SUPABASE}/auth/v1/settings`]: () => json({ message: "unavailable" }, 503),
    [signUpUrl]: () =>
      json({
        id: "account-of-carol",
        aud: "authenticated",
        identities: [{ id: "identity" }],
        created_at: "2026-01-01T00:00:00Z",
        app_metadata: {},
        user_metadata: {},
      }),
  });
  const { app } = testApp();
  assert.equal((await register(app, newPerson)).json().next, "confirm-email");
});

test("the confirmation email leads back to the screen the person signed up from", async (t) => {
  const sent = supabaseSignUp(t);
  const { app } = testApp();
  await register(app, newPerson);
  await register(app, { ...newPerson, username: "carol2", returnTo: "/join/AB12?from=qr" });
  const redirectTo = sent
    .filter((request) => request.url.startsWith(signUpUrl))
    .map((request) => new URL(request.url).searchParams.get("redirect_to"));
  assert.deepEqual(redirectTo, [
    "https://datsmysong.test",
    "https://datsmysong.test/join/AB12?from=qr",
  ]);
});

test("a confirmation email only ever leads to the web app", async (t) => {
  const sent = supabaseSignUp(t);
  const { app } = testApp();
  for (const returnTo of [
    "https://evil.example",
    "//evil.example",
    "/\\evil.example",
    "javascript:alert(1)",
    "join/AB12",
    "/join/AB12#x",
    "/join/\nAB12",
    "",
  ]) {
    const response = await register(app, { ...newPerson, returnTo });
    assert.equal(response.statusCode, 400, returnTo);
  }
  assert.deepEqual(sent, []);
});

test("signing up again finishes an account whose profile is missing, and only that", async (t) => {
  supabaseSignUp(t);
  const { app, calls, profiles } = testApp();
  profiles.set("account-of-carol@example.com", "carol-profile");
  const response = await register(app, newPerson);
  assert.equal(response.statusCode, 200);
  assert.deepEqual(calls.createProfile, []);
});

test("signing up runs as a visitor, never with the service key", async (t) => {
  const sent = supabaseSignUp(t);
  const { app } = testApp();
  await register(app, { ...newPerson, displayName: "Caroline" });
  assert.equal(sent[0].headers.get("apikey"), "test-anon-key");
  assert.doesNotMatch(sent[0].headers.get("authorization") ?? "", /service/);
  assert.equal(JSON.parse(sent[0].body).email, newPerson.email);
});

test("sign-up details are checked before anything is created", async (t) => {
  const sent = supabaseSignUp(t);
  const { app } = testApp();
  for (const invalid of [
    { ...newPerson, username: "ca" },
    { ...newPerson, username: "carolinewashere" + "x" },
    { ...newPerson, username: "carol!" },
    { ...newPerson, username: "carol martin" },
    { ...newPerson, email: "not-an-email" },
    { ...newPerson, password: "1234567" },
    { ...newPerson, password: "x".repeat(73) },
    // 72 characters, but 144 bytes: bcrypt would ignore half of it.
    { ...newPerson, password: "é".repeat(72) },
    { ...newPerson, displayName: "ab" },
    { ...newPerson, displayName: "x".repeat(21) },
    { email: newPerson.email, password: newPerson.password },
  ]) {
    const response = await register(app, invalid);
    assert.equal(response.statusCode, 400, JSON.stringify(invalid));
  }
  assert.deepEqual(sent, []);
});
