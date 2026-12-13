import assert from "node:assert/strict";
import { test } from "node:test";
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
