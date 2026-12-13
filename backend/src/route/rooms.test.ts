import assert from "node:assert/strict";
import { test } from "node:test";
import { bearer, fakeStore, ids, testApp, tokens } from "../testing/fakes";

const roomUrl = `/room/${ids.room}`;

test("a room ends only for its host", async (t) => {
  await t.test("a stranger is told no such room exists, and it stays active", async () => {
    const { app, room, calls, liveRooms } = testApp();
    const response = await app.inject({
      method: "POST",
      url: `${roomUrl}/end`,
      headers: bearer(tokens.mallory),
    });
    assert.equal(response.statusCode, 404);
    assert.equal(room.isActive, true);
    assert.deepEqual(calls.endRoom, []);
    assert.deepEqual(liveRooms.closed, []);
  });

  await t.test("a member is refused", async () => {
    const { app, room } = testApp();
    const response = await app.inject({
      method: "POST",
      url: `${roomUrl}/end`,
      headers: bearer(tokens.bob),
    });
    assert.equal(response.statusCode, 403);
    assert.equal(room.isActive, true);
  });

  await t.test("the host ends it", async () => {
    const { app, room, liveRooms } = testApp();
    const response = await app.inject({
      method: "POST",
      url: `${roomUrl}/end`,
      headers: bearer(tokens.alice),
    });
    assert.equal(response.statusCode, 204);
    assert.equal(room.isActive, false);
    assert.deepEqual(liveRooms.closed, [ids.room]);
  });

  await t.test("an id in uppercase ends the live room too", async () => {
    const { app, room, calls, liveRooms } = testApp();
    const response = await app.inject({
      method: "POST",
      url: `/room/${ids.room.toUpperCase()}/end`,
      headers: bearer(tokens.alice),
    });
    assert.equal(response.statusCode, 204);
    assert.equal(room.isActive, false);
    assert.equal(calls.endRoom[0][0], ids.room);
    assert.deepEqual(liveRooms.historyRead, [ids.room]);
    assert.deepEqual(liveRooms.closed, [ids.room]);
  });

  await t.test("a history that cannot be saved does not keep the room playing", async () => {
    const { store, room } = fakeStore();
    const { app, liveRooms } = testApp({
      store: {
        ...store,
        async endRoom() {
          room.isActive = false;
          return {
            outcome: "ended-without-history",
            error: new Error("Saving the room history failed"),
          };
        },
      },
    });
    const response = await app.inject({
      method: "POST",
      url: `${roomUrl}/end`,
      headers: bearer(tokens.alice),
    });
    assert.equal(response.statusCode, 204);
    assert.deepEqual(liveRooms.closed, [ids.room]);
  });

  await t.test("an ended room cannot end again", async () => {
    const { app, room } = testApp();
    room.isActive = false;
    const response = await app.inject({
      method: "POST",
      url: `${roomUrl}/end`,
      headers: bearer(tokens.alice),
    });
    assert.equal(response.statusCode, 409);
  });
});

test("ending and leaving only accept POST with a bearer token", async () => {
  const { app } = testApp();
  for (const action of ["end", "leave"]) {
    const asGet = await app.inject({
      method: "GET",
      url: `${roomUrl}/${action}`,
      headers: bearer(tokens.alice),
    });
    assert.equal(asGet.statusCode, 404, `GET ${action}`);

    const anonymous = await app.inject({
      method: "POST",
      url: `${roomUrl}/${action}`,
    });
    assert.equal(anonymous.statusCode, 401, `anonymous POST ${action}`);
  }
});

test("leaving a room", async (t) => {
  await t.test("a member leaves", async () => {
    const { app, calls } = testApp();
    const response = await app.inject({
      method: "POST",
      url: `${roomUrl}/leave`,
      headers: bearer(tokens.bob),
    });
    assert.equal(response.statusCode, 204);
    assert.deepEqual(calls.leaveRoom, [[ids.room, ids.bob]]);
  });

  await t.test("a stranger is told no such room exists", async () => {
    const { app, calls } = testApp();
    const response = await app.inject({
      method: "POST",
      url: `${roomUrl}/leave`,
      headers: bearer(tokens.mallory),
    });
    assert.equal(response.statusCode, 404);
    assert.deepEqual(calls.leaveRoom, []);
  });
});

test("room settings", async (t) => {
  const url = `${roomUrl}/configuration`;
  const valid = {
    voteSkipping: true,
    voteSkippingPercentage: 60,
    maxMusicPerUser: 4,
    maxMusicDuration: 300,
  };

  await t.test("an anonymous caller is refused, whatever the body", async () => {
    const { app, calls } = testApp();
    for (const payload of [valid, { ...valid, maxMusicDuration: -1 }]) {
      const response = await app.inject({ method: "POST", url, payload });
      assert.equal(response.statusCode, 401);
    }
    assert.deepEqual(calls.updateRoomConfiguration, []);
  });

  await t.test("a member who is not the host is refused", async () => {
    const { app, calls } = testApp();
    const response = await app.inject({
      method: "POST",
      url,
      payload: valid,
      headers: bearer(tokens.bob),
    });
    assert.equal(response.statusCode, 403);
    assert.deepEqual(calls.updateRoomConfiguration, []);
  });

  await t.test("values out of range are refused", async () => {
    const { app, calls } = testApp();
    for (const invalid of [
      { voteSkippingPercentage: -1 },
      { voteSkippingPercentage: 101 },
      { voteSkippingPercentage: 55.5 },
      { maxMusicPerUser: 0 },
      { maxMusicPerUser: 999 },
      { maxMusicDuration: -1 },
      { maxMusicDuration: 1.5 },
      { voteSkipping: "yes" },
    ]) {
      const response = await app.inject({
        method: "POST",
        url,
        payload: { ...valid, ...invalid },
        headers: bearer(tokens.alice),
      });
      assert.equal(response.statusCode, 400, JSON.stringify(invalid));
    }
    assert.deepEqual(calls.updateRoomConfiguration, []);
  });

  await t.test("the host saves them on the room's own settings", async () => {
    const { app, calls } = testApp();
    const response = await app.inject({
      method: "POST",
      url,
      payload: valid,
      headers: bearer(tokens.alice),
    });
    assert.equal(response.statusCode, 204);
    assert.deepEqual(calls.updateRoomConfiguration, [
      [ids.configuration, valid],
    ]);
  });

  await t.test("the old path is gone", async () => {
    const { app } = testApp();
    const response = await app.inject({
      method: "POST",
      url: `/room/configuration/${ids.configuration}`,
      payload: valid,
    });
    assert.equal(response.statusCode, 404);
  });
});

test("a room's summary", async (t) => {
  await t.test("a forged, unsigned session cookie is not a credential", async () => {
    const { app } = testApp();
    const forged = encodeURIComponent(
      JSON.stringify({
        access_token: "not-a-real-jwt",
        refresh_token: "r",
        expires_at: 4102444800,
        user: { id: "alice" },
      })
    );
    const response = await app.inject({
      method: "GET",
      url: roomUrl,
      headers: { cookie: `sb-projectref-auth-token=${forged}` },
    });
    assert.equal(response.statusCode, 401);
  });

  await t.test("an unknown token is refused", async () => {
    const { app } = testApp();
    const response = await app.inject({
      method: "GET",
      url: roomUrl,
      headers: bearer("not-a-real-jwt"),
    });
    assert.equal(response.statusCode, 401);
  });

  await t.test("a signed-in stranger is told no such room exists", async () => {
    const { app } = testApp();
    const response = await app.inject({
      method: "GET",
      url: roomUrl,
      headers: bearer(tokens.mallory),
    });
    assert.equal(response.statusCode, 404);
  });

  await t.test("a banned member is refused", async () => {
    const { app, members } = testApp();
    members.set(ids.bob, { hasLeft: false, banned: true });
    const response = await app.inject({
      method: "GET",
      url: roomUrl,
      headers: bearer(tokens.bob),
    });
    assert.equal(response.statusCode, 403);
  });

  await t.test("a member who left can still read it", async () => {
    const { app, members } = testApp();
    members.set(ids.bob, { hasLeft: true, banned: false });
    const response = await app.inject({
      method: "GET",
      url: roomUrl,
      headers: bearer(tokens.bob),
    });
    assert.equal(response.statusCode, 200);
  });

  await t.test("it holds only what the screen shows", async () => {
    const { app } = testApp();
    const response = await app.inject({
      method: "GET",
      url: roomUrl,
      headers: bearer(tokens.alice),
    });
    assert.equal(response.statusCode, 200);
    assert.doesNotMatch(response.body, /account_id|accountId|username|banned/);
    assert.deepEqual(response.json().participants[1], {
      profile: { id: ids.bob, nickname: "Bob", userProfileId: ids.bob },
    });
  });

  await t.test("tracks are looked up by the URL the history stores", async () => {
    const requested: [string, string][] = [];
    const { app } = testApp({
      findTrack: async (serviceId, url) => {
        requested.push([serviceId, url]);
        return null;
      },
    });
    await app.inject({
      method: "GET",
      url: roomUrl,
      headers: bearer(tokens.alice),
    });
    assert.deepEqual(requested, [
      [ids.spotify, "https://open.spotify.com/track/first"],
    ]);
  });

  await t.test("a path that is not a room id is refused", async () => {
    const { app } = testApp();
    const response = await app.inject({
      method: "GET",
      url: "/room/not-a-uuid",
      headers: bearer(tokens.alice),
    });
    assert.equal(response.statusCode, 400);
  });
});

test("a room's live queue is for the people in it", async () => {
  const { app, members } = testApp();
  const url = `/roomStorage/${ids.room}`;

  assert.equal((await app.inject({ url })).statusCode, 401);
  assert.equal(
    (await app.inject({ url, headers: bearer(tokens.mallory) })).statusCode,
    404
  );
  assert.equal(
    (await app.inject({ url, headers: bearer(tokens.bob) })).statusCode,
    200
  );
  members.set(ids.bob, { hasLeft: true, banned: false });
  assert.equal(
    (await app.inject({ url, headers: bearer(tokens.bob) })).statusCode,
    403
  );
});

test("every room route accepts its id in uppercase", async () => {
  const { app, calls } = testApp();
  const upper = ids.room.toUpperCase();

  const live = await app.inject({ url: `/roomStorage/${upper}`, headers: bearer(tokens.bob) });
  assert.equal(live.statusCode, 200);
  assert.equal(live.json().currentActiveRoom, ids.room);

  const summary = await app.inject({ url: `/room/${upper}`, headers: bearer(tokens.bob) });
  assert.equal(summary.statusCode, 200);

  const left = await app.inject({
    method: "POST",
    url: `/room/${upper}/leave`,
    headers: bearer(tokens.bob),
  });
  assert.equal(left.statusCode, 204);
  assert.deepEqual(calls.leaveRoom, [[ids.room, ids.bob]]);
});

test("a stranger cannot tell someone else's room from no room at all", async () => {
  const { app } = testApp();
  const unknownRoom = "00000000-0000-4000-8000-0000000000ff";
  const settings = {
    voteSkipping: true,
    voteSkippingPercentage: 60,
    maxMusicPerUser: 4,
    maxMusicDuration: 300,
  };
  for (const [method, path, payload] of [
    ["GET", "", undefined],
    ["POST", "/end", undefined],
    ["POST", "/leave", undefined],
    ["POST", "/configuration", settings],
  ] as const) {
    const existing = await app.inject({
      method,
      url: `/room/${ids.room}${path}`,
      headers: bearer(tokens.mallory),
      payload,
    });
    const missing = await app.inject({
      method,
      url: `/room/${unknownRoom}${path}`,
      headers: bearer(tokens.mallory),
      payload,
    });
    assert.equal(existing.statusCode, 404, `${method} ${path}`);
    assert.deepEqual(existing.json(), missing.json(), `${method} ${path}`);
  }
});

const newRoom = {
  name: "Soirée",
  code: "SOIREE",
  service: ids.spotify,
  voteSkipping: true,
  voteSkippingNeeded: 70,
  maxMusicPerUser: 5,
  maxMusicDuration: 300,
};

test("a room's name and code fit the database", async () => {
  const { app } = testApp();
  const create = (payload: object) =>
    app.inject({
      method: "POST",
      url: "/rooms/create",
      headers: bearer(tokens.alice),
      payload: { ...newRoom, ...payload },
    });

  for (const field of ["name", "code"]) {
    assert.equal((await create({ [field]: "é".repeat(64) })).statusCode, 201, field);
    for (const invalid of ["é".repeat(65), "", "   "]) {
      const response = await create({ [field]: invalid });
      assert.equal(response.statusCode, 400, `${field}: "${invalid}"`);
    }
  }
});

test("a room's vote skipping percentage is a whole number", async () => {
  const { app } = testApp();
  const response = await app.inject({
    method: "POST",
    url: "/rooms/create",
    headers: bearer(tokens.alice),
    payload: { ...newRoom, voteSkippingNeeded: 55.5 },
  });
  assert.equal(response.statusCode, 400);
});

test("a room for an unknown streaming service is refused", async () => {
  const { store } = fakeStore();
  const { app } = testApp({
    store: { ...store, createRoom: async () => ({ outcome: "unknown-service" }) },
  });
  const response = await app.inject({
    method: "POST",
    url: "/rooms/create",
    headers: bearer(tokens.alice),
    payload: newRoom,
  });
  assert.equal(response.statusCode, 400);
  assert.deepEqual(response.json(), { error: "Unknown streaming service" });
});
