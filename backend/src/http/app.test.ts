import assert from "node:assert/strict";
import { test } from "node:test";
import {
  rejectedTokenLimit,
  signInRateLimit,
  userRateLimit,
  visitorRateLimit,
} from "../lib/security";
import {
  bearer,
  fakeAuthenticator,
  fakeStore,
  ids,
  testApp,
  tokens,
} from "../testing/fakes";

test("bound services say which services are bound, never the tokens", async () => {
  const { app } = testApp();
  const response = await app.inject({
    url: "/user/bound",
    headers: bearer(tokens.alice),
  });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json(), [{ service_id: ids.spotify }]);
  assert.doesNotMatch(response.body, /token|expires/);
});

test("signed-in routes refuse a caller without a bearer token", async () => {
  const { app } = testApp();
  for (const [method, url] of [
    ["GET", "/user/bound"],
    ["GET", "/recent-musics"],
    ["DELETE", `/streaming-service/${ids.spotify}`],
    ["POST", "/rooms/create"],
  ] as const) {
    const response = await app.inject({ method, url });
    assert.equal(response.statusCode, 401, `${method} ${url}`);
    assert.deepEqual(response.json(), { error: "Authentication required" });
  }
});

test("storage failures reach the logs, not the client", async () => {
  const { store } = fakeStore();
  const { app } = testApp({
    store: {
      ...store,
      async boundServiceIds() {
        throw new Error("relation bound_services does not exist");
      },
    },
  });
  const response = await app.inject({
    url: "/user/bound",
    headers: bearer(tokens.alice),
  });
  assert.equal(response.statusCode, 500);
  assert.deepEqual(response.json(), {
    error: "Something went wrong on our side",
  });
});

test("a room code already in use is a conflict", async () => {
  const { store } = fakeStore();
  const { app } = testApp({
    store: { ...store, createRoom: async () => ({ outcome: "code-taken" }) },
  });
  const response = await app.inject({
    method: "POST",
    url: "/rooms/create",
    headers: bearer(tokens.alice),
    payload: {
      name: "Soirée",
      code: "SOIREE",
      service: ids.spotify,
      voteSkipping: true,
      voteSkippingNeeded: 70,
      maxMusicPerUser: 5,
      maxMusicDuration: 300,
    },
  });
  assert.equal(response.statusCode, 409);
});

const perVisitor = visitorRateLimit.max;

test("every route is rate limited", async () => {
  const { app } = testApp();
  const statuses = [];
  for (let i = 0; i <= perVisitor; i++) {
    statuses.push((await app.inject({ url: "/health" })).statusCode);
  }
  assert.deepEqual(statuses.slice(0, perVisitor), Array(perVisitor).fill(200));
  assert.equal(statuses[perVisitor], 429);
});

test("account routes have a stricter limit", async () => {
  const { app } = testApp();
  const statuses = [];
  for (let i = 0; i <= signInRateLimit.max; i++) {
    const response = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: {},
    });
    statuses.push(response.statusCode);
  }
  assert.deepEqual(
    statuses.slice(0, signInRateLimit.max),
    Array(signInRateLimit.max).fill(400)
  );
  assert.equal(statuses[signInRateLimit.max], 429);
});

test("a party on one network can all sign in within a minute", async () => {
  const { app } = testApp();
  const guests = 30;
  const authorize = new URL("http://127.0.0.1:9/auth/v1/authorize");
  authorize.searchParams.set(
    "redirect_to",
    "https://api.datsmysong.test/auth/callback?redirect_url=datsmysong://"
  );
  for (let i = 0; i < guests; i++) {
    const response = await app.inject({
      url: `/auth/redirection?redirect_url=${encodeURIComponent(authorize.href)}`,
    });
    assert.equal(response.statusCode, 200, `guest ${i + 1}`);
  }
});

test("visitors behind Cloudflare get a bucket each", async () => {
  const { app } = testApp();
  const fromCloudflare = (visitor: string) =>
    app.inject({
      url: "/health",
      remoteAddress: "172.18.0.5",
      headers: { "cf-connecting-ip": visitor },
    });
  for (let i = 0; i < perVisitor; i++) await fromCloudflare("203.0.113.1");

  assert.equal((await fromCloudflare("203.0.113.1")).statusCode, 429);
  assert.equal((await fromCloudflare("203.0.113.2")).statusCode, 200);
});

test("an IPv6 visitor gets one bucket for their whole /64", async () => {
  const { app } = testApp();
  const fromCloudflare = (visitor: string) =>
    app.inject({
      url: "/health",
      remoteAddress: "172.18.0.5",
      headers: { "cf-connecting-ip": visitor },
    });
  for (let i = 0; i < perVisitor; i++) {
    await fromCloudflare(`2001:db8:1:2:${i.toString(16)}::1`);
  }

  assert.equal((await fromCloudflare("2001:db8:1:2:ffff::1")).statusCode, 429);
  assert.equal((await fromCloudflare("2001:db8:1:3::1")).statusCode, 200);
});

test("an IPv4 visitor is one bucket however its address is written", async () => {
  const { app } = testApp();
  const fromCloudflare = (visitor: string) =>
    app.inject({
      url: "/health",
      remoteAddress: "172.18.0.5",
      headers: { "cf-connecting-ip": visitor },
    });
  for (let i = 0; i < perVisitor; i++) {
    await fromCloudflare(i % 2 ? "203.0.113.9" : "::ffff:203.0.113.9");
  }

  assert.equal((await fromCloudflare("203.0.113.9")).statusCode, 429);
});

test("a direct client cannot pick its bucket", async () => {
  const { app } = testApp();
  const direct = (claimed: string) =>
    app.inject({
      url: "/health",
      remoteAddress: "198.51.100.7",
      headers: { "cf-connecting-ip": claimed, "x-forwarded-for": claimed },
    });
  for (let i = 0; i < perVisitor; i++) await direct(`203.0.113.${i % 250}`);

  assert.equal((await direct("203.0.113.250")).statusCode, 429);
});

test("one signed-in user has their own limit, wherever they call from", async () => {
  const { app } = testApp();
  const asAlice = (i: number) =>
    app.inject({
      url: "/user/bound",
      remoteAddress: "172.18.0.5",
      headers: { ...bearer(tokens.alice), "cf-connecting-ip": `203.0.113.${i % 250}` },
    });
  for (let i = 0; i < userRateLimit.max; i++) {
    assert.equal((await asAlice(i)).statusCode, 200, `call ${i + 1}`);
  }

  const refused = await asAlice(userRateLimit.max);
  assert.equal(refused.statusCode, 429);
  assert.match(String(refused.headers["retry-after"]), /^\d+$/);
  const bob = await app.inject({ url: "/user/bound", headers: bearer(tokens.bob) });
  assert.equal(bob.statusCode, 200);
});

test("a visitor guessing tokens stops reaching the auth provider", async () => {
  let providerCalls = 0;
  const provider = fakeAuthenticator();
  const { app } = testApp({
    authenticate: (token) => {
      providerCalls++;
      return provider(token);
    },
  });
  const guess = (token: string, visitor = "203.0.113.7") =>
    app.inject({
      url: "/user/bound",
      remoteAddress: "172.18.0.5",
      headers: { ...bearer(token), "cf-connecting-ip": visitor },
    });

  for (let i = 0; i < rejectedTokenLimit.max; i++) {
    assert.equal((await guess(`forged-${i}`)).statusCode, 401);
  }
  const statuses = [];
  for (let i = 0; i < 20; i++) statuses.push((await guess(`forged-x${i}`)).statusCode);

  assert.deepEqual(statuses, Array(20).fill(429));
  assert.equal(providerCalls, rejectedTokenLimit.max);
  assert.equal((await guess(tokens.alice, "203.0.113.8")).statusCode, 200);
});

test("API responses carry security headers", async () => {
  const { app } = testApp();
  const { headers } = await app.inject({ url: "/health" });
  assert.match(String(headers["content-security-policy"]), /default-src 'none'/);
  assert.match(String(headers["content-security-policy"]), /frame-ancestors 'none'/);
  assert.match(String(headers["strict-transport-security"]), /max-age=\d+/);
  assert.equal(headers["x-content-type-options"], "nosniff");
  assert.equal(headers["referrer-policy"], "no-referrer");
  assert.equal(headers["x-frame-options"], "SAMEORIGIN");
});

test("sign-in routes that answer JSON or redirect allow no script", async () => {
  const { app } = testApp();
  for (const request of [
    { method: "POST", url: "/auth/register", payload: {} },
    { method: "GET", url: "/auth/callback" },
    { method: "GET", url: "/auth/callback/bind/spotify" },
    { method: "GET", url: "/" },
  ] as const) {
    const { headers } = await app.inject(request);
    const policy = String(headers["content-security-policy"]);
    assert.match(policy, /default-src 'none'/, request.url);
    assert.doesNotMatch(policy, /script-src/, request.url);
  }
});

test("no proxy may rewrite an HTML response", async () => {
  const { app } = testApp();
  app.get("/page", (_request, reply) => reply.type("text/html").send("<p>Page</p>"));
  app.get("/cached-page", (_request, reply) =>
    reply.header("cache-control", "private, no-store").type("text/html").send("<p>Page</p>")
  );

  const page = await app.inject({ url: "/page" });
  assert.equal(page.headers["cache-control"], "no-transform");
  const cachedPage = await app.inject({ url: "/cached-page" });
  assert.equal(cachedPage.headers["cache-control"], "private, no-store, no-transform");
  const json = await app.inject({ url: "/health" });
  assert.equal(json.headers["cache-control"], undefined);
});
