import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test, type TestContext } from "node:test";
import vm from "node:vm";
import { serviceIds } from "../lib/linkProviders";
import { inertJson } from "../route/AuthRedirectionGET";
import {
  fakeNetwork,
  json,
  SUPABASE,
  supabaseSession,
} from "../testing/fakeNetwork";
import { testApp } from "../testing/fakes";

const BACKEND = "https://api.datsmysong.test";
const FRONTEND = "https://datsmysong.test";
const verifierCookie = "sb-127-auth-token-code-verifier";
const verifier = "a".repeat(112);

function authorizeUrl(
  redirectUrl = FRONTEND,
  { callback = `${BACKEND}/auth/callback`, authorize = `${SUPABASE}/auth/v1/authorize` } = {}
) {
  const url = new URL(authorize);
  url.searchParams.set("provider", "google");
  url.searchParams.set(
    "redirect_to",
    `${callback}?redirect_url=${redirectUrl}&sb_flow_id=flow`
  );
  url.searchParams.set("code_challenge", "challenge");
  url.searchParams.set("code_challenge_method", "s256");
  return url.href;
}

function inDevelopment(t: TestContext) {
  const previous = process.env.NODE_ENV;
  process.env.NODE_ENV = "development";
  t.after(() => {
    process.env.NODE_ENV = previous;
  });
}
// ─── /auth/redirection ───────────────────────────────────────────────────────

test("the redirection page sends the browser on to Supabase only", async () => {
  const { app } = testApp();
  const target = authorizeUrl();
  for (const url of [
    // As the app sends it from now on.
    `/auth/redirection?redirect_url=${encodeURIComponent(target)}`,
    // As earlier builds send it, unencoded.
    `/auth/redirection?redirect_url=${target}`,
  ]) {
    const response = await app.inject({ url });
    assert.equal(response.statusCode, 200, url);
    const settings = JSON.parse(
      response.body.match(/<script type="application\/json" id="settings">(.*?)<\/script>/)![1]
    );
    assert.deepEqual(settings, { target, verifierCookie });
  }
});

test("the redirection page keeps the provider the sign-in goes through, for the callback only", async () => {
  const { app } = testApp();
  const response = await app.inject({
    url: `/auth/redirection?redirect_url=${encodeURIComponent(authorizeUrl())}`,
  });
  const cookie = response.cookies.find((c) => c.name === "sign_in_provider");
  assert.equal(cookie?.value, "google");
  assert.equal(cookie?.path, "/auth/callback");
  assert.equal(cookie?.httpOnly, true);
  assert.equal(cookie?.secure, true);
  assert.equal(cookie?.sameSite, "Lax");
  assert.equal(cookie?.maxAge, 600);

  const other = new URL(authorizeUrl());
  other.searchParams.set("provider", "github");
  const unknown = await app.inject({
    url: `/auth/redirection?redirect_url=${encodeURIComponent(other.href)}`,
  });
  assert.equal(unknown.statusCode, 200);
  assert.equal(unknown.cookies.find((c) => c.name === "sign_in_provider"), undefined);
});

/** Both forms the app sends `redirect_url` in: encoded, and unencoded from earlier builds. */
const redirections = (target: string) => [
  `/auth/redirection?redirect_url=${encodeURIComponent(target)}`,
  `/auth/redirection?redirect_url=${target}`,
];

test("the redirection page accepts an API address written with extra slashes", async () => {
  const { app } = testApp();
  for (const callback of [
    `${BACKEND}//auth/callback`,
    `${BACKEND}/auth/callback/`,
    `${BACKEND}/auth//callback`,
  ]) {
    for (const url of redirections(authorizeUrl(FRONTEND, { callback }))) {
      const response = await app.inject({ url });
      assert.equal(response.statusCode, 200, url);
    }
  }
});

test("the redirection page refuses other Supabase pages and other API paths", async () => {
  const { app } = testApp();
  const targets = [
    authorizeUrl(FRONTEND, { authorize: `${SUPABASE}/auth/v1/authorize/extra` }),
    authorizeUrl(FRONTEND, { authorize: `${SUPABASE}/auth/v1/authorizes` }),
    authorizeUrl(FRONTEND, { authorize: `${SUPABASE}/v1/authorize` }),
    authorizeUrl(FRONTEND, { callback: `${BACKEND}/auth/callbacks` }),
    authorizeUrl(FRONTEND, { callback: `${BACKEND}/auth/callback/bind/spotify` }),
    authorizeUrl(FRONTEND, { callback: `${BACKEND}/other/auth/callback` }),
    authorizeUrl(FRONTEND, { callback: `${BACKEND}/auth/redirection` }),
  ];
  for (const target of targets) {
    for (const url of redirections(target)) {
      const response = await app.inject({ url });
      assert.equal(response.statusCode, 400, url);
    }
  }
});

test("the redirection page sends the browser to Supabase over HTTPS only", async (t) => {
  const previous = process.env.SUPABASE_URL;
  t.after(() => {
    process.env.SUPABASE_URL = previous;
  });
  const { app } = testApp();
  for (const [supabase, status] of [
    ["http://project.supabase.example", 400],
    ["https://project.supabase.example", 200],
  ] as const) {
    process.env.SUPABASE_URL = supabase;
    const target = authorizeUrl(FRONTEND, { authorize: `${supabase}/auth/v1/authorize` });
    for (const url of redirections(target)) {
      const response = await app.inject({ url });
      assert.equal(response.statusCode, status, url);
    }
  }
});

test("the redirection page's settings cannot close their script element", () => {
  const value = { target: "</script><script>alert(1)</script><!-- & -->" };
  const json = inertJson(value);
  assert.doesNotMatch(json, /[<>&]/);
  assert.deepEqual(JSON.parse(json), value);
});

test("the redirection page refuses any other destination", async () => {
  const { app } = testApp();
  const refused = [
    "javascript:document.title=document.cookie;void(0)",
    "https://evil.example/authorize",
    "data:text/html,hello",
    `${SUPABASE}/auth/v1/verify?redirect_to=${FRONTEND}`,
    // Supabase, but coming back somewhere else.
    authorizeUrl("https://evil.example/collect"),
    authorizeUrl().replace(encodeURIComponent(BACKEND), encodeURIComponent("https://evil.example")),
    "https://accounts.spotify.com/authorize",
  ];
  for (const redirectUrl of refused) {
    for (const url of [
      `/auth/redirection?redirect_url=${redirectUrl}#code_verifier=planted`,
      `/auth/redirection?redirect_url=${encodeURIComponent(redirectUrl)}`,
    ]) {
      const response = await app.inject({ url });
      assert.equal(response.statusCode, 400, url);
      assert.doesNotMatch(response.body, /<script|javascript|evil|location/i, url);
      assert.equal(response.headers["set-cookie"], undefined, url);
    }
  }
  const missing = await app.inject({ url: "/auth/redirection" });
  assert.equal(missing.statusCode, 400);
});

test("only the redirection page's own script may run", async () => {
  const { app } = testApp();
  const response = await app.inject({
    url: `/auth/redirection?redirect_url=${encodeURIComponent(authorizeUrl())}`,
  });
  const policy = String(response.headers["content-security-policy"]);
  const script = pageScript(response.body);
  const hash = createHash("sha256").update(script).digest("base64");
  const scriptSrc = policy.split(";").map((d) => d.trim()).find((d) => d.startsWith("script-src"));
  assert.equal(scriptSrc, `script-src 'sha256-${hash}'`);
  assert.match(policy, /frame-ancestors 'none'/);
});

test("the redirection page reaches the browser as the server wrote it", async () => {
  const { app } = testApp();
  const response = await app.inject({
    url: `/auth/redirection?redirect_url=${encodeURIComponent(authorizeUrl())}`,
  });
  assert.match(String(response.headers["cache-control"]), /\bno-transform\b/);
  // Rocket Loader leaves this script alone even where a proxy rewrites HTML.
  assert.match(response.body, /<script data-cfasync="false">/);
  // Nothing to load from elsewhere, such as a font a proxy could move.
  assert.doesNotMatch(response.body, /\b(?:href|src)=/);
  assert.doesNotMatch(String(response.headers["content-security-policy"]), /https?:|font-src/);
});

/** The redirection page's only script that runs, as the browser reads it. */
function pageScript(body: string) {
  return body.match(/<script(?![^>]*\btype=)[^>]*>([\s\S]*?)<\/script>/)![1];
}

/** Runs the redirection page's script in a fake browser. */
async function runRedirectionPage(fragment: string, protocol = "https:") {
  const { app } = testApp();
  const response = await app.inject({
    url: `/auth/redirection?redirect_url=${encodeURIComponent(authorizeUrl())}`,
  });
  const settings = response.body.match(/id="settings">(.*?)<\/script>/)![1];
  const script = pageScript(response.body);
  const cookies: string[] = [];
  const navigations: string[] = [];
  const elements: Record<string, { textContent: string; hidden?: boolean }> = {
    settings: { textContent: settings },
    status: { textContent: "Redirection en cours..." },
    loader: { textContent: "" },
  };
  vm.runInNewContext(script, {
    URLSearchParams,
    JSON,
    document: {
      getElementById: (id: string) => elements[id],
      set cookie(value: string) {
        cookies.push(value);
      },
    },
    location: {
      hash: fragment,
      protocol,
      replace: (url: string) => navigations.push(url),
    },
  });
  return { cookies, navigations, status: elements.status.textContent };
}

test("the redirection page keeps the verifier for the callback only, briefly", async () => {
  const { cookies, navigations } = await runRedirectionPage(
    `#code_verifier=${verifier}`
  );
  assert.deepEqual(cookies, [
    `${verifierCookie}=${verifier}; Path=/auth/callback; Max-Age=600; SameSite=Lax; Secure`,
  ]);
  assert.deepEqual(navigations, [authorizeUrl()]);

  const local = await runRedirectionPage(`#code_verifier=${verifier}`, "http:");
  assert.doesNotMatch(local.cookies[0], /Secure/);
});

test("the redirection page writes no cookie from a malformed verifier", async () => {
  for (const fragment of [
    "",
    "#code_verifier=short",
    `#code_verifier=${verifier}%3B%20Domain%3Ddatsmysong.app`,
    `#code_verifier=${verifier};Path=/`,
  ]) {
    const { cookies, navigations, status } = await runRedirectionPage(fragment);
    assert.deepEqual(cookies, [], fragment);
    assert.deepEqual(navigations, [], fragment);
    assert.match(status, /plus valide/);
  }
});

// ─── /auth/callback ──────────────────────────────────────────────────────────

const callback = (redirectUrl: string, code = "code") =>
  `/auth/callback?code=${code}&redirect_url=${encodeURIComponent(redirectUrl)}`;

test("a sign-in never sends its session to another site", async (t) => {
  const sent = fakeNetwork(t, {});
  const { app } = testApp();
  for (const redirectUrl of [
    "https://evil.example/collect",
    "javascript:alert(1)",
    "http://localhost:8081",
    "exp://192.168.1.10:8081",
    "https://datsmysong.test.evil.example",
    // The web app's origin, under another scheme.
    `blob:${FRONTEND}/0b5e3f4c-1d2e-4f5a-8b9c-0d1e2f3a4b5c`,
    "http://datsmysong.test",
    "",
  ]) {
    const response = await app.inject({
      url: callback(redirectUrl),
      cookies: { [verifierCookie]: verifier },
    });
    assert.equal(response.statusCode, 400, redirectUrl);
    assert.equal(response.headers.location, undefined, redirectUrl);
    assert.doesNotMatch(response.body, /tokens=/);
  }
  // Earlier versions split the URL instead of reading the parameter.
  const smuggled = await app.inject({
    url: "/auth/callback?code=code&x=redirect_url=https://evil.example&redirect_url=https://evil.example",
    cookies: { [verifierCookie]: verifier },
  });
  assert.equal(smuggled.statusCode, 400);
  for (const [first, second] of [
    [FRONTEND, "https://evil.example"],
    ["https://evil.example", FRONTEND],
    [FRONTEND, FRONTEND],
  ]) {
    const duplicated = await app.inject({
      url: `/auth/callback?code=code&redirect_url=${encodeURIComponent(first)}&redirect_url=${encodeURIComponent(second)}`,
      cookies: { [verifierCookie]: verifier },
    });
    assert.equal(duplicated.statusCode, 400, `${first} then ${second}`);
    assert.equal(duplicated.headers.location, undefined);
  }
  assert.deepEqual(sent, [], "no code was traded");
});

function supabaseTokenEndpoint(t: TestContext, session = supabaseSession("alice-account")) {
  return fakeNetwork(t, {
    [`${SUPABASE}/auth/v1/token?grant_type=pkce`]: () => json(session),
  });
}

test("a sign-in returns its session to the web app", async (t) => {
  const sent = supabaseTokenEndpoint(t);
  const { app } = testApp();
  const response = await app.inject({
    url: callback(`${FRONTEND}/auth?sb_flow_id=x#old`),
    cookies: {
      [verifierCookie]: verifier,
      "sb-127-auth-token": "an-old-session",
      unrelated: "kept",
    },
  });

  assert.equal(response.statusCode, 302);
  assert.equal(response.headers["cache-control"], "private, no-store");
  const session = supabaseSession("alice-account");
  assert.equal(
    response.headers.location,
    `${FRONTEND}/auth?sb_flow_id=x#tokens=${encodeURIComponent(session.refresh_token)};${encodeURIComponent(session.access_token)}`
  );
  assert.equal(JSON.parse(sent[0].body).code_verifier, verifier);

  const cleared = response.cookies.map((c) => `${c.name} ${c.path} ${c.value}`);
  assert.deepEqual(cleared.sort(), [
    "sb-127-auth-token / ",
    `${verifierCookie} / `,
    `${verifierCookie} /auth/callback `,
  ]);
});

test("a sign-in returns its session to the native app", async (t) => {
  supabaseTokenEndpoint(t);
  const { app } = testApp();
  const response = await app.inject({
    url: callback("datsmysong://"),
    cookies: { [verifierCookie]: verifier },
  });
  assert.equal(response.statusCode, 302);
  assert.match(String(response.headers.location), /^datsmysong:\/\/#tokens=refresh-of-alice-account;/);
});

test("development also returns to Expo Go and local servers", async (t) => {
  inDevelopment(t);
  supabaseTokenEndpoint(t);
  const { app } = testApp();
  for (const redirectUrl of ["exp://192.168.1.10:8081", "http://localhost:8081"]) {
    const response = await app.inject({
      url: callback(redirectUrl),
      cookies: { [verifierCookie]: verifier },
    });
    assert.equal(response.statusCode, 302, redirectUrl);
    assert.ok(String(response.headers.location).startsWith(redirectUrl), redirectUrl);
  }
});

test("a sign-in comes back through the callback the API address leads to, slashes and all", async (t) => {
  supabaseTokenEndpoint(t);
  const { app } = testApp();
  for (const path of ["//auth/callback", "/auth/callback/"]) {
    const response = await app.inject({
      url: `${BACKEND}${path}?code=code&redirect_url=${encodeURIComponent(FRONTEND)}`,
      cookies: { [verifierCookie]: verifier },
    });
    assert.equal(response.statusCode, 302, path);
    assert.match(String(response.headers.location), /#tokens=/, path);
  }
});

test("a sign-in without its verifier trades nothing, and the app says it expired", async (t) => {
  const sent = supabaseTokenEndpoint(t);
  const { app } = testApp();
  const response = await app.inject({ url: callback(`${FRONTEND}/#old`) });
  assert.equal(response.statusCode, 302);
  assert.equal(response.headers.location, `${FRONTEND}/?sign_in_error=expired`);
  assert.deepEqual(sent, []);
});

test("a refused sign-in code goes back to the app, with no detail from Supabase", async (t) => {
  fakeNetwork(t, {
    [`${SUPABASE}/auth/v1/token`]: () =>
      json({ code: "flow_state_not_found", msg: "invalid flow state, no valid flow state found" }, 404),
  });
  const { app, calls } = testApp();
  const response = await app.inject({
    url: callback("datsmysong://"),
    cookies: { [verifierCookie]: verifier },
  });
  assert.equal(response.statusCode, 302);
  assert.equal(response.headers.location, "datsmysong://?sign_in_error=expired");
  assert.deepEqual(calls.createProfile, []);
});

test("a sign-in Supabase cannot finish on its side goes back to the app", async (t) => {
  fakeNetwork(t, {
    [`${SUPABASE}/auth/v1/token`]: () => json({ code: "unexpected_failure", msg: "boom" }, 500),
  });
  const { app } = testApp();
  const response = await app.inject({
    url: callback(FRONTEND),
    cookies: { [verifierCookie]: verifier },
  });
  assert.equal(response.headers.location, `${FRONTEND}/?sign_in_error=failed`);
});

test("a sign-in that comes back without a code says whether the person cancelled, and nothing else", async (t) => {
  const sent = fakeNetwork(t, {});
  const { app } = testApp();
  const destination = encodeURIComponent(`${FRONTEND}/auth`);
  for (const [query, location] of [
    [
      `error=access_denied&error_code=provider_error&error_description=${encodeURIComponent("<script>x</script>")}`,
      `${FRONTEND}/auth?sign_in_error=cancelled`,
    ],
    ["error=server_error&error_description=Database+error", `${FRONTEND}/auth?sign_in_error=failed`],
    ["", `${FRONTEND}/auth?sign_in_error=failed`],
  ]) {
    const response = await app.inject({
      url: `/auth/callback?redirect_url=${destination}&${query}`,
      cookies: { [verifierCookie]: verifier, sign_in_provider: "google" },
    });
    assert.equal(response.statusCode, 302, query);
    assert.equal(response.headers.location, location, query);
    const cleared = response.cookies.filter((c) => c.value === "").map((c) => c.name);
    assert.deepEqual(cleared.sort(), [verifierCookie, verifierCookie, "sign_in_provider"]);
  }
  // Without a destination of the app's, there is nowhere to go back to.
  const lost = await app.inject({ url: "/auth/callback?redirect_url=https://evil.example&error=access_denied" });
  assert.equal(lost.statusCode, 400);
  assert.equal(lost.headers.location, undefined);
  assert.deepEqual(sent, []);
});

test("a first sign-in creates the profile, and Spotify's binds the account", async (t) => {
  supabaseTokenEndpoint(t, supabaseSession("new-account", { provider: "spotify" }));
  const { app, calls, bindings } = testApp();
  const response = await app.inject({
    url: callback(FRONTEND),
    cookies: { [verifierCookie]: verifier, sign_in_provider: "spotify" },
  });
  assert.equal(response.statusCode, 302);
  assert.deepEqual(calls.createProfile, [
    { accountId: "new-account", nickname: "Alice Martin", username: null },
  ]);
  const bound = bindings.get(`profile-of-new-account ${serviceIds.spotify}`);
  assert.equal(bound?.accessToken, "spotify-access");
  assert.equal(bound?.refreshToken, "spotify-refresh");
});

test("only a sign-in through Spotify binds Spotify, whichever provider created the account", async (t) => {
  // Created with Spotify, signing in with Google now: Google's token is no Spotify token.
  const viaGoogle = supabaseSession("spotify-account", { provider: "spotify" });
  viaGoogle.provider_token = "google-access";
  viaGoogle.provider_refresh_token = "google-refresh";
  // Created with Google, signing in with Spotify now.
  const viaSpotify = supabaseSession("google-account", { provider: "google" });
  viaSpotify.provider_token = "spotify-access";
  viaSpotify.provider_refresh_token = "spotify-refresh";
  const sessions = [viaGoogle, viaSpotify];
  fakeNetwork(t, { [`${SUPABASE}/auth/v1/token?grant_type=pkce`]: () => json(sessions.shift()) });
  const { app, bindings } = testApp();

  for (const provider of ["google", "spotify"]) {
    const response = await app.inject({
      url: callback(FRONTEND),
      cookies: { [verifierCookie]: verifier, sign_in_provider: provider },
    });
    assert.match(String(response.headers.location), /#tokens=/, provider);
  }
  assert.deepEqual([...bindings.keys()], [`profile-of-google-account ${serviceIds.spotify}`]);
  assert.equal(
    bindings.get(`profile-of-google-account ${serviceIds.spotify}`)?.accessToken,
    "spotify-access"
  );
});

test("a Spotify sign-in that shares no access still signs the person in", async (t) => {
  const session = supabaseSession("new-account", { provider: "spotify" });
  session.provider_refresh_token = null;
  supabaseTokenEndpoint(t, session);
  const { app, bindings } = testApp();
  const response = await app.inject({
    url: callback(FRONTEND),
    cookies: { [verifierCookie]: verifier, sign_in_provider: "spotify" },
  });
  assert.match(String(response.headers.location), /#tokens=/);
  assert.equal(bindings.size, 0);
});
