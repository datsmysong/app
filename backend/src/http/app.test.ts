import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultRateLimit } from "../lib/security";
import { bearer, fakeStore, ids, testApp, tokens } from "../testing/fakes";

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

test("every route is rate limited", async () => {
  const { app } = testApp();
  const statuses = [];
  for (let i = 0; i < 51; i++) {
    statuses.push((await app.inject({ url: "/health" })).statusCode);
  }
  assert.deepEqual(statuses.slice(0, 50), Array(50).fill(200));
  assert.equal(statuses[50], 429);
});

test("account routes have a stricter limit", async () => {
  const { app } = testApp();
  const statuses = [];
  for (let i = 0; i < 11; i++) {
    const response = await app.inject({
      method: "POST",
      url: "/auth/register",
      payload: {},
    });
    statuses.push(response.statusCode);
  }
  assert.deepEqual(statuses.slice(0, 10), Array(10).fill(400));
  assert.equal(statuses[10], 429);
});

test("visitors behind Cloudflare get a bucket each", async () => {
  const { app } = testApp();
  const fromCloudflare = (visitor: string) =>
    app.inject({
      url: "/health",
      remoteAddress: "172.18.0.5",
      headers: { "cf-connecting-ip": visitor },
    });
  for (let i = 0; i < 50; i++) await fromCloudflare("203.0.113.1");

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
  for (let i = 0; i < defaultRateLimit.max; i++) {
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
  for (let i = 0; i < defaultRateLimit.max; i++) {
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
  for (let i = 0; i < 50; i++) await direct(`203.0.113.${i}`);

  assert.equal((await direct("203.0.113.200")).statusCode, 429);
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

test("OAuth pages may run their inline script but not be framed", async () => {
  const { app } = testApp();
  const { headers } = await app.inject({ url: "/auth/redirection" });
  const policy = String(headers["content-security-policy"]);
  assert.match(policy, /script-src 'unsafe-inline'/);
  assert.match(policy, /frame-ancestors 'none'/);
  assert.equal(headers["cross-origin-opener-policy"], undefined);
});
