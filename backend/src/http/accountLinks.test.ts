import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test, type TestContext } from "node:test";
import { createAccountLinks } from "../lib/accountLinks";
import { serviceIds } from "../lib/linkProviders";
import type { OneTimeStore } from "../lib/oneTimeStore";
import { userRateLimit } from "../lib/security";
import { fakeNetwork, json, type SentRequest } from "../testing/fakeNetwork";
import { bearer, ids, testApp, tokens } from "../testing/fakes";

const BACKEND = "https://api.datsmysong.test";
const FRONTEND = "https://datsmysong.test";
/** Over HTTPS, only the API's own host can set it. */
const LINK_COOKIE = "__Host-link_flow";

// ─── Account linking ─────────────────────────────────────────────────────────

const SPOTIFY_TOKEN = "https://accounts.spotify.com/api/token";
// https://developers.soundcloud.com/docs/api/guide#authentication
const SOUNDCLOUD_AUTHORIZE = "https://secure.soundcloud.com/authorize";
const SOUNDCLOUD_TOKEN = "https://secure.soundcloud.com/oauth/token";

const s256 = (verifier: string) => createHash("sha256").update(verifier).digest("base64url");

/** The PKCE challenges of the SoundCloud authorization pages the tests opened. */
const soundCloudChallenges = new Set<string>();

/**
 * SoundCloud's token endpoint as its guide describes it: a confidential
 * client, and a verifier matching the S256 challenge its authorization page
 * was opened with.
 */
function soundCloudToken({ body }: SentRequest) {
  const form = new URLSearchParams(body);
  const verifier = form.get("code_verifier");
  const valid =
    form.get("grant_type") === "authorization_code" &&
    form.get("client_id") === "test-soundcloud-id" &&
    form.get("client_secret") === "test-soundcloud-secret" &&
    form.get("redirect_uri") === BACKEND &&
    form.get("code") !== null &&
    verifier !== null &&
    soundCloudChallenges.has(s256(verifier));
  if (!valid) return json({ error: "invalid_grant" }, 400);
  return json({
    access_token: "sc-access",
    refresh_token: "sc-refresh",
    expires_in: 3599,
    scope: "",
  });
}

function providers(t: TestContext, status = 200) {
  return fakeNetwork(t, {
    [SPOTIFY_TOKEN]: () =>
      status === 200
        ? json({ access_token: "linked-access", refresh_token: "linked-refresh" })
        : json({ error: "invalid_grant", error_description: "Invalid authorization code" }, status),
    [SOUNDCLOUD_TOKEN]: soundCloudToken,
  });
}

async function startLink(
  app: ReturnType<typeof testApp>["app"],
  {
    service = "spotify",
    token = tokens.alice,
    returnTo = `${FRONTEND}/profile/account/integration`,
  } = {}
) {
  const response = await app.inject({
    method: "POST",
    url: `/auth/link/${service}/start`,
    headers: bearer(token),
    // Older clients sent the scopes, which the server now chooses.
    payload: { returnTo, scopes: "user-read-email streaming" },
  });
  const url = response.statusCode === 200 ? new URL(response.json().url) : null;
  if (url && url.origin + url.pathname === SOUNDCLOUD_AUTHORIZE) {
    soundCloudChallenges.add(url.searchParams.get("code_challenge") ?? "");
  }
  const cookie = response.cookies.find((c) => c.name === LINK_COOKIE);
  return { response, url, state: url?.searchParams.get("state") ?? "", cookie };
}

const callbackPath = (service: string) =>
  service === "spotify" ? "/auth/callback/bind/spotify" : "/";

test("linking starts only for a signed-in caller", async () => {
  const { app } = testApp();
  const response = await app.inject({
    method: "POST",
    url: "/auth/link/spotify/start",
    payload: { returnTo: FRONTEND },
  });
  assert.equal(response.statusCode, 401);
  const complete = await app.inject({
    method: "POST",
    url: "/auth/link/complete",
    payload: { link: "anything" },
  });
  assert.equal(complete.statusCode, 401);
});

test("linking returns only to the app", async () => {
  const { app } = testApp();
  for (const returnTo of ["https://evil.example", "javascript:alert(1)", "exp://host"]) {
    const { response } = await startLink(app, { returnTo });
    assert.equal(response.statusCode, 400, returnTo);
    assert.equal(response.headers["set-cookie"], undefined);
  }
});

test("a web link keeps its state in a short-lived, signed, host-only, script-proof cookie", async () => {
  const { app } = testApp();
  const { url, state, cookie } = await startLink(app);

  assert.equal(url?.origin + url!.pathname, "https://accounts.spotify.com/authorize");
  assert.equal(url?.searchParams.get("redirect_uri"), `${BACKEND}/auth/callback/bind/spotify`);
  assert.equal(url?.searchParams.get("code_challenge_method"), "S256");
  assert.equal(
    url?.searchParams.get("scope"),
    "user-read-playback-state user-modify-playback-state user-read-currently-playing playlist-read-private playlist-read-collaborative playlist-modify-private playlist-modify-public user-library-read user-library-modify"
  );
  assert.ok(state.length >= 43);
  assert.ok(cookie);
  assert.equal(cookie.httpOnly, true);
  assert.equal(cookie.secure, true);
  assert.equal(cookie.sameSite, "Lax");
  assert.equal(cookie.path, "/");
  assert.equal(cookie.maxAge, 600);
  // Signed: its value ends with a signature.
  assert.match(cookie.value, /\.[A-Za-z0-9+/_-]+$/);
});

test("a link callback without the right state binds nothing", async (t) => {
  const sent = providers(t);
  const { app, bindings } = testApp();
  const { state, cookie } = await startLink(app);

  const attempts = [
    { url: "/auth/callback/bind/spotify?code=attacker-code" },
    { url: "/auth/callback/bind/spotify?code=attacker-code&state=guess" },
    { url: "/auth/callback/bind/spotify?code=attacker-code", cookies: { [LINK_COOKIE]: cookie!.value } },
    {
      url: "/auth/callback/bind/spotify?code=attacker-code&state=guess",
      cookies: { [LINK_COOKIE]: cookie!.value },
    },
    // Signed for another state.
    {
      url: `/auth/callback/bind/spotify?code=attacker-code&state=${state}`,
      cookies: { [LINK_COOKIE]: cookie!.value.replace(/.$/, (c) => (c === "A" ? "B" : "A")) },
    },
    // The right state, on the other provider's callback.
    { url: `/?code=attacker-code&state=${state}`, cookies: { [LINK_COOKIE]: cookie!.value } },
  ];
  for (const attempt of attempts) {
    const response = await app.inject(attempt);
    assert.equal(response.statusCode, 400, attempt.url);
    assert.equal(response.headers.location, undefined, attempt.url);
  }
  assert.equal(bindings.size, 0);
  assert.deepEqual(sent, []);
});

test("a web link binds the account to the profile that started it", async (t) => {
  const sent = providers(t);
  const { app, bindings } = testApp();
  const { url, state, cookie } = await startLink(app);

  const response = await app.inject({
    url: `/auth/callback/bind/spotify?code=good-code&state=${state}`,
    cookies: { [LINK_COOKIE]: cookie!.value },
  });

  assert.equal(response.statusCode, 302);
  assert.equal(response.headers.location, `${FRONTEND}/profile/account/integration`);
  assert.deepEqual([...bindings.keys()], [`${ids.alice} ${serviceIds.spotify}`]);
  assert.equal(bindings.get(`${ids.alice} ${serviceIds.spotify}`)?.accessToken, "linked-access");
  const cleared = response.cookies.find((c) => c.name === LINK_COOKIE);
  assert.equal(cleared?.value, "");

  const body = new URLSearchParams(sent[0].body);
  assert.equal(body.get("code"), "good-code");
  assert.equal(body.get("redirect_uri"), `${BACKEND}/auth/callback/bind/spotify`);
  // The verifier the start's challenge was made from.
  const challenge = createHash("sha256").update(body.get("code_verifier")!).digest("base64url");
  assert.equal(url?.searchParams.get("code_challenge"), challenge);
});

test("a spoofed host never changes the redirect URI sent to providers", async (t) => {
  const sent = providers(t);
  const { app } = testApp();
  const forwardedFromProxy = {
    remoteAddress: "172.18.0.5",
    headers: {
      ...bearer(tokens.alice),
      host: "evil.example",
      "x-forwarded-host": "evil.example",
      "x-forwarded-proto": "http",
    },
  };
  const start = await app.inject({
    method: "POST",
    url: "/auth/link/soundcloud/start",
    payload: { returnTo: FRONTEND },
    ...forwardedFromProxy,
  });
  const url = new URL(start.json().url);
  assert.equal(url.searchParams.get("redirect_uri"), BACKEND);
  const cookie = start.cookies.find((c) => c.name === LINK_COOKIE)!;

  await app.inject({
    url: `/?code=code&state=${url.searchParams.get("state")}`,
    cookies: { [LINK_COOKIE]: cookie.value },
    ...forwardedFromProxy,
  });
  assert.equal(new URLSearchParams(sent[0].body).get("redirect_uri"), BACKEND);
});

test("a provider's refusal goes back to the app, with none of its details", async (t) => {
  for (const status of [400, 503]) {
    providers(t, status);
    const { app, bindings } = testApp();
    const { state, cookie } = await startLink(app);
    const response = await app.inject({
      url: `/auth/callback/bind/spotify?code=bad&state=${state}`,
      cookies: { [LINK_COOKIE]: cookie!.value },
    });
    assert.equal(response.statusCode, 302, String(status));
    assert.equal(
      response.headers.location,
      `${FRONTEND}/profile/account/integration?link_error=failed`
    );
    assert.equal(bindings.size, 0);
    t.mock.restoreAll();
  }
});

test("an unreachable provider sends the person back to the app", async (t) => {
  t.mock.method(globalThis, "fetch", async () => {
    throw new TypeError("fetch failed");
  });
  const { app } = testApp();
  const { state } = await startLink(app, { returnTo: "datsmysong://" });
  const response = await app.inject({ url: `/auth/callback/bind/spotify?code=c&state=${state}` });
  assert.equal(response.statusCode, 302);
  assert.equal(response.headers.location, "datsmysong://?link_error=failed");
});

test("declining on the provider's page goes back to the app, unlinked, saying so", async (t) => {
  const sent = providers(t);
  const { app, bindings } = testApp();
  const declined = await startLink(app);
  const response = await app.inject({
    url: `/auth/callback/bind/spotify?error=access_denied&error_description=${encodeURIComponent("<b>Nope</b>")}&state=${declined.state}`,
    cookies: { [LINK_COOKIE]: declined.cookie!.value },
  });
  assert.equal(response.statusCode, 302);
  assert.equal(
    response.headers.location,
    `${FRONTEND}/profile/account/integration?link_error=cancelled`
  );

  // Any other reason, or none, is a failure: no provider text goes through.
  const other = await startLink(app, { returnTo: "datsmysong://" });
  const failed = await app.inject({
    url: `/auth/callback/bind/spotify?error=server_error&error_description=Oops&state=${other.state}`,
  });
  assert.equal(failed.headers.location, "datsmysong://?link_error=failed");
  assert.equal(bindings.size, 0);
  assert.deepEqual(sent, []);
});

test("SoundCloud links through its current endpoints, with PKCE", async (t) => {
  const sent = providers(t);
  const { app, bindings } = testApp();
  const { url, state, cookie } = await startLink(app, { service: "soundcloud" });

  assert.equal(url!.origin + url!.pathname, SOUNDCLOUD_AUTHORIZE);
  assert.equal(url!.searchParams.get("response_type"), "code");
  assert.equal(url!.searchParams.get("client_id"), "test-soundcloud-id");
  assert.equal(url!.searchParams.get("redirect_uri"), BACKEND);
  assert.equal(url!.searchParams.get("code_challenge_method"), "S256");
  assert.match(url!.searchParams.get("code_challenge") ?? "", /^[\w-]{43}$/);
  assert.equal(url!.searchParams.get("state"), state);

  const response = await app.inject({
    url: `/?code=sc-code&state=${state}`,
    cookies: { [LINK_COOKIE]: cookie!.value },
  });
  assert.equal(response.statusCode, 302);
  assert.equal(response.headers.location, `${FRONTEND}/profile/account/integration`);
  assert.equal(bindings.get(`${ids.alice} ${serviceIds.soundcloud}`)?.accessToken, "sc-access");
  const verifier = new URLSearchParams(sent[0].body).get("code_verifier")!;
  assert.equal(s256(verifier), url!.searchParams.get("code_challenge"));
});

test("the SoundCloud stub refuses a code without the verifier of its challenge", async (t) => {
  providers(t);
  const { url } = await startLink(testApp().app, { service: "soundcloud" });
  assert.ok(url);
  const trade = (verifier?: string) => {
    const body = new URLSearchParams({
      grant_type: "authorization_code",
      client_id: "test-soundcloud-id",
      client_secret: "test-soundcloud-secret",
      redirect_uri: BACKEND,
      code: "sc-code",
    });
    if (verifier !== undefined) body.set("code_verifier", verifier);
    return fetch(SOUNDCLOUD_TOKEN, { method: "POST", body });
  };
  // What the API sent before it used PKCE.
  assert.equal((await trade()).status, 400);
  assert.equal((await trade("b".repeat(43))).status, 400);
});

test("a web link's state works once", async (t) => {
  const sent = providers(t);
  const { app, bindings } = testApp();
  const { state, cookie } = await startLink(app);
  const callback = {
    url: `/auth/callback/bind/spotify?code=good-code&state=${state}`,
    cookies: { [LINK_COOKIE]: cookie!.value },
  };
  assert.equal((await app.inject(callback)).statusCode, 302);
  bindings.clear();

  const replay = await app.inject(callback);
  assert.equal(replay.statusCode, 400);
  assert.equal(bindings.size, 0);
  assert.equal(sent.length, 1);
});

test("a web link started too long ago is refused, even with its cookie", async (t) => {
  const sent = providers(t);
  const time = clock();
  const { app } = testApp({ accountLinks: createAccountLinks({ now: time.now }) });
  const { state, cookie } = await startLink(app);
  time.advance(10 * 60_000);
  const response = await app.inject({
    url: `/auth/callback/bind/spotify?code=c&state=${state}`,
    cookies: { [LINK_COOKIE]: cookie!.value },
  });
  assert.equal(response.statusCode, 400);
  assert.deepEqual(sent, []);
});

test("starting a link again replaces the one in progress, for that service only", async (t) => {
  providers(t);
  const { app } = testApp();
  const first = await startLink(app);
  const soundcloud = await startLink(app, { service: "soundcloud" });
  const bob = await startLink(app, { token: tokens.bob });
  const second = await startLink(app);

  const callback = ({ state, cookie }: typeof first, service = "spotify") =>
    app.inject({
      url: `${callbackPath(service)}?code=c&state=${state}`,
      cookies: { [LINK_COOKIE]: cookie!.value },
    });
  assert.equal((await callback(first)).statusCode, 400);
  assert.equal((await callback(second)).statusCode, 302);
  assert.equal((await callback(soundcloud, "soundcloud")).statusCode, 302);
  assert.equal((await callback(bob)).statusCode, 302);
});

test("over plain HTTP on this machine, the link cookie keeps its plain name", async (t) => {
  const previous = process.env.BACKEND_URL;
  process.env.BACKEND_URL = "http://localhost:3000";
  t.after(() => {
    process.env.BACKEND_URL = previous;
  });
  providers(t);
  const { app, bindings } = testApp();
  const start = await app.inject({
    method: "POST",
    url: "/auth/link/spotify/start",
    headers: bearer(tokens.alice),
    payload: { returnTo: FRONTEND },
  });
  const cookie = start.cookies.find((c) => c.name === "link_flow");
  assert.ok(cookie);
  assert.equal(cookie.secure, undefined);
  const state = new URL(start.json().url).searchParams.get("state");
  const back = await app.inject({
    url: `/auth/callback/bind/spotify?code=c&state=${state}`,
    cookies: { link_flow: cookie.value },
  });
  assert.equal(back.statusCode, 302);
  assert.equal(bindings.size, 1);
});

test("each link store holds a thousand entries at most", () => {
  const { starts, pending } = createAccountLinks();
  for (const store of [starts, pending] as OneTimeStore<unknown>[]) {
    const first = store.add(0, { scope: "s" });
    for (let i = 1; i <= 1000; i++) store.add(i, { scope: "s" });
    assert.equal(store.size, 1000);
    assert.equal(store.take(first, "s"), null);
  }
});

// ─── Native account linking ──────────────────────────────────────────────────

function clock() {
  let now = 1_000_000;
  return { now: () => now, advance: (ms: number) => (now += ms) };
}

async function linkInBrowser(
  app: ReturnType<typeof testApp>["app"],
  { service = "soundcloud", token = tokens.alice } = {}
) {
  const { state, cookie, response } = await startLink(app, {
    service,
    token,
    returnTo: "datsmysong://",
  });
  assert.equal(response.statusCode, 200);
  assert.equal(cookie, undefined, "the in-app browser would never get it");
  const back = await app.inject({ url: `${callbackPath(service)}?code=code&state=${state}` });
  return { back, state, link: new URL(String(back.headers.location)).searchParams.get("link") ?? "" };
}

const complete = (app: ReturnType<typeof testApp>["app"], link: string, token = tokens.alice) =>
  app.inject({
    method: "POST",
    url: "/auth/link/complete",
    headers: bearer(token),
    payload: { link },
  });

test("a native link binds only once its app completes it", async (t) => {
  providers(t);
  const { app, bindings } = testApp();
  const { back, link } = await linkInBrowser(app);

  assert.equal(back.statusCode, 302);
  assert.match(String(back.headers.location), /^datsmysong:\/\/\?link=[\w-]{43}$/);
  assert.equal(back.headers["cache-control"], "private, no-store");
  assert.doesNotMatch(String(back.headers.location), /sc-access|sc-refresh/);
  assert.equal(bindings.size, 0);

  const response = await complete(app, link);
  assert.equal(response.statusCode, 204);
  assert.equal(bindings.get(`${ids.alice} ${serviceIds.soundcloud}`)?.accessToken, "sc-access");
});

test("a native link's state works once", async (t) => {
  providers(t);
  const { app } = testApp();
  const { state } = await linkInBrowser(app);
  const replay = await app.inject({ url: `/?code=code&state=${state}` });
  assert.equal(replay.statusCode, 400);
});

test("someone else's link id misses like an unknown one, and stays for its profile", async (t) => {
  providers(t);
  const { app, bindings } = testApp();
  const { link } = await linkInBrowser(app);

  const stolen = await complete(app, link, tokens.mallory);
  const unknown = await complete(app, "unknown", tokens.mallory);
  assert.equal(stolen.statusCode, 400);
  assert.equal(stolen.body, unknown.body);
  assert.equal(bindings.size, 0);

  assert.equal((await complete(app, link)).statusCode, 204);
  assert.equal(bindings.get(`${ids.alice} ${serviceIds.soundcloud}`)?.accessToken, "sc-access");
});

test("a link a stranger started cannot be completed by whoever finished it", async (t) => {
  providers(t);
  const { app, bindings } = testApp();
  // Mallory starts, Alice's browser goes through the provider's page.
  const { link } = await linkInBrowser(app, { token: tokens.mallory });
  const response = await complete(app, link, tokens.alice);
  assert.equal(response.statusCode, 400);
  assert.equal(bindings.size, 0);
});

test("a native link's state on the other provider's callback misses, and stays", async (t) => {
  const sent = providers(t);
  const { app } = testApp();
  const { state } = await startLink(app, { returnTo: "datsmysong://" });
  const elsewhere = await app.inject({ url: `/?code=c&state=${state}` });
  assert.equal(elsewhere.statusCode, 400);
  assert.deepEqual(sent, []);
  const back = await app.inject({ url: `/auth/callback/bind/spotify?code=c&state=${state}` });
  assert.equal(back.statusCode, 302);
});

test("a native link id works once", async (t) => {
  providers(t);
  const { app } = testApp();
  const { link } = await linkInBrowser(app);
  assert.equal((await complete(app, link)).statusCode, 204);
  assert.equal((await complete(app, link)).statusCode, 400);
});

test("a native link expires after five minutes", async (t) => {
  providers(t);
  const time = clock();
  const { app, bindings } = testApp({ accountLinks: createAccountLinks({ now: time.now }) });
  const { link } = await linkInBrowser(app);
  time.advance(5 * 60_000);
  assert.equal((await complete(app, link)).statusCode, 400);
  assert.equal(bindings.size, 0);
});

test("a native link started too long ago is refused", async (t) => {
  const sent = providers(t);
  const time = clock();
  const { app } = testApp({ accountLinks: createAccountLinks({ now: time.now }) });
  const { state } = await startLink(app, { returnTo: "datsmysong://" });
  time.advance(10 * 60_000);
  const response = await app.inject({ url: `/auth/callback/bind/spotify?code=c&state=${state}` });
  assert.equal(response.statusCode, 400);
  assert.deepEqual(sent, []);
});

test("completing links has the per-user limit", async () => {
  const { app } = testApp();
  const statuses = [];
  for (let i = 0; i <= userRateLimit.max; i++) {
    statuses.push((await complete(app, "unknown")).statusCode);
  }
  assert.equal(statuses[userRateLimit.max - 1], 400);
  assert.equal(statuses[userRateLimit.max], 429);
});
