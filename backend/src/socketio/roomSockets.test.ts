import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { RoomJSON } from "commons/backend-types";
import type { QueueAddResult } from "commons/socket.io-types";
import { bearer, ids, tokens } from "../testing/fakes";
import {
  type ClientSocket,
  eventsDuring,
  join,
  type LiveRoomServer,
  liveRoomServer,
  nextEvent,
  refusal,
  search,
  trackUrl,
} from "../testing/sockets";
import { roomJoinLimit, socketEventBudget, socketHandshakeLimit } from "../lib/security";
import { MAX_PENDING_REQUESTS } from "../musicplatform/remotes/SoundCloudRemote";
import { MAX_HISTORY_LENGTH, MAX_SOCKETS_PER_PROFILE } from "./Room";

// Every handler failure must be caught by the server, never left unhandled.
const unhandled: unknown[] = [];
const recordUnhandled = (reason: unknown) => unhandled.push(reason);
before(() => process.on("unhandledRejection", recordUnhandled));
after(() => {
  process.off("unhandledRejection", recordUnhandled);
  assert.deepEqual(unhandled, []);
});

const add = (socket: ClientSocket, url: string, claimedId?: string) =>
  new Promise<QueueAddResult>((resolve) =>
    socket.emit("queue:add", url, claimedId, resolve)
  );

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test("a socket without a valid token is refused before any room data", async (t) => {
  const server = await liveRoomServer();
  t.after(server.close);

  for (const auth of [
    undefined,
    {},
    { token: "" },
    { token: 42 },
    { token: ["token-bob"] },
    { token: "made-up" },
    { host: true },
  ]) {
    const refused = await refusal(server.client(auth));
    assert.deepEqual(refused.data, { reason: "signed-out" }, JSON.stringify(auth));
    assert.equal(refused.queueSeen, false);
  }
  assert.equal(server.liveRooms.getRoom(ids.room), null);
  assert.deepEqual(server.platform.lookups, []);
});

test("only the room's current members are let in", async (t) => {
  const server = await liveRoomServer();
  t.after(server.close);

  const stranger = await refusal(server.client({ token: tokens.mallory }));
  assert.deepEqual(stranger.data, { reason: "not-a-member" });
  assert.equal(stranger.queueSeen, false);
  assert.equal(server.liveRooms.getRoom(ids.room), null);

  server.members.set(ids.mallory, { hasLeft: false, banned: true });
  const banned = await refusal(server.client({ token: tokens.mallory }));
  assert.deepEqual(banned.data, { reason: "not-a-member" });

  server.members.set(ids.mallory, { hasLeft: true, banned: false });
  const formerMember = await refusal(server.client({ token: tokens.mallory }));
  assert.deepEqual(formerMember.data, { reason: "not-a-member" });

  const otherRoom = "00000000-0000-4000-8000-0000000000bb";
  const unknown = await refusal(
    server.client({ token: tokens.bob }, `/room/${otherRoom}`)
  );
  assert.deepEqual(unknown.data, { reason: "not-a-member" });

  const queue = await join(server.client({ token: tokens.bob }));
  assert.equal(queue.currentActiveRoom, ids.room);
});

test("an ended room lets nobody in", async (t) => {
  const server = await liveRoomServer();
  t.after(server.close);
  server.room.isActive = false;

  for (const token of [tokens.alice, tokens.bob]) {
    const refused = await refusal(server.client({ token }));
    assert.deepEqual(refused.data, { reason: "room-ended" });
    assert.equal(refused.queueSeen, false);
  }
});

test("a room id spelled in uppercase is no room", async (t) => {
  const server = await liveRoomServer();
  t.after(server.close);

  const refused = await refusal(
    server.client({ token: tokens.bob }, `/room/${ids.room.toUpperCase()}`)
  );
  assert.equal(refused.message, "Invalid namespace");
  assert.equal(refused.queueSeen, false);
  assert.equal(server.liveRooms.getRoom(ids.room), null);
});

test("only the host drives the player, whatever a member claims", async (t) => {
  const server = await liveRoomServer();
  t.after(server.close);
  const host = server.client({ token: tokens.alice });
  const member = server.client({ token: tokens.bob, host: true });
  await join(host);
  await join(member);

  member.emit("player:pause");
  member.emit("player:play");
  member.emit("player:skip");
  member.emit("player:previous");
  member.emit("player:setVolume", 100);
  member.emit("player:seekTo", 0);
  member.emit("player:playTrack", trackUrl("chosen"));
  const memberEvents = await eventsDuring(member, 200);
  assert.deepEqual(server.remote.calls, []);
  assert.deepEqual(memberEvents, []);

  host.emit("player:pause");
  assert.deepEqual(await nextEvent(host, "player:pause"), { error: null });
  assert.deepEqual(server.remote.calls, ["pause"]);
});

test("the host's player gets requests only from the host's own commands", async (t) => {
  const server = await liveRoomServer({ player: "host-app" });
  t.after(server.close);
  const host = server.client({ token: tokens.alice });
  const member = server.client({ token: tokens.bob, host: true });
  await join(host);
  await join(member);

  const hostEvents = eventsDuring(host, 200);
  const memberEvents = eventsDuring(member, 200);
  member.emit("player:pause");
  assert.deepEqual(await hostEvents, []);
  assert.deepEqual(await memberEvents, []);

  const request = nextEvent(host, "player:pauseRequest");
  host.emit("player:pause");
  await request;
  // An answer from anyone but the host's socket is not the player's answer.
  member.emit("player:pauseRequest", { data: null, error: "forged" });
  host.emit("player:pauseRequest", { data: undefined, error: null });
  assert.deepEqual(await nextEvent(host, "player:pause"), { error: null });
});

test("the host's latest connection drives the player, then the previous one", async (t) => {
  const server = await liveRoomServer({ player: "host-app" });
  t.after(server.close);
  const firstDevice = server.client({ token: tokens.alice });
  const secondDevice = server.client({ token: tokens.alice });
  await join(firstDevice);
  await join(secondDevice);

  const firstEvents = eventsDuring(firstDevice, 200);
  const asked = nextEvent(secondDevice, "player:playRequest");
  firstDevice.emit("player:play");
  await asked;
  assert.deepEqual(await firstEvents, []);

  // The request that device never answered fails as soon as it leaves.
  const failed = nextEvent(firstDevice, "player:play");
  secondDevice.disconnect();
  assert.deepEqual(await failed, {
    data: null,
    error: "The host's player disconnected",
  });

  const askedAgain = nextEvent(firstDevice, "player:playRequest");
  firstDevice.emit("player:play");
  await askedAgain;
});

test("a player that never answers fails the request in time", async (t) => {
  const server = await liveRoomServer({ player: "host-app" });
  t.after(server.close);
  const host = server.client({ token: tokens.alice });
  await join(host);

  host.emit("player:pause");
  const answer = await nextEvent(host, "player:pause", 7000);
  assert.deepEqual(answer, { data: null, error: "The host's player did not answer" });
});

test("tracks are added in the name of whoever is signed in", async (t) => {
  const server = await liveRoomServer();
  t.after(server.close);
  const member = server.client({ token: tokens.bob });
  await join(member);

  const update = nextEvent<RoomJSON>(member, "queue:update");
  assert.deepEqual(await add(member, trackUrl("first"), ids.alice), { added: true });
  const { queue } = await update;
  assert.equal(queue.length, 1);
  assert.equal(queue[0].addedBy, ids.bob);
});

test("a member's repeated votes count once, whatever id they claim", async (t) => {
  const server = await liveRoomServer();
  t.after(server.close);
  const member = server.client({ token: tokens.bob });
  await join(member);

  let update = nextEvent<RoomJSON>(member, "queue:update");
  member.emit("queue:voteSkip", -1, "made-up-voter-1");
  assert.deepEqual((await update).voteSkipActualTrack, [ids.bob]);

  update = nextEvent<RoomJSON>(member, "queue:update");
  member.emit("queue:voteSkip", -1, "made-up-voter-2");
  assert.deepEqual((await update).voteSkipActualTrack, []);
  assert.deepEqual(server.remote.calls, []);

  await add(member, trackUrl("queued"));
  update = nextEvent<RoomJSON>(member, "queue:update");
  member.emit("queue:voteSkip", 0, ids.alice);
  assert.deepEqual((await update).queue[0].votes, [ids.bob]);
});

test("votes to skip a track last until another track plays", async (t) => {
  const server = await liveRoomServer();
  t.after(server.close);
  const member = server.client({ token: tokens.bob });
  await join(member);
  const room = server.liveRooms.getRoom(ids.room);
  assert.ok(room);

  member.emit("queue:voteSkip", -1);
  await nextEvent(member, "queue:update");
  const playing = (await server.remote.getPlaybackState()).data;
  assert.ok(playing);
  room.setPlaybackState(playing);
  assert.deepEqual(room.toJSON().voteSkipActualTrack, [ids.bob]);
  room.setPlaybackState({ ...playing, currentTime: 5000 });
  assert.deepEqual(room.toJSON().voteSkipActualTrack, [ids.bob]);
  room.setPlaybackState({ ...playing, url: trackUrl("next") });
  assert.deepEqual(room.toJSON().voteSkipActualTrack, []);
});

test("votes counted together skip the playing track once", async (t) => {
  const server = await liveRoomServer();
  t.after(server.close);
  server.counts.members = 3;
  server.rules.voteSkippingPercentage = 60;
  const host = server.client({ token: tokens.alice });
  await join(host);
  const room = server.liveRooms.getRoom(ids.room);
  assert.ok(room);

  const outcomes = await Promise.all(
    [ids.alice, ids.bob, ids.mallory].map((voter) => room.toggleVoteSkip(-1, voter))
  );
  assert.deepEqual(outcomes, ["counted", "skipped-playing-track", "counted"]);
  assert.deepEqual(server.remote.calls, ["next"]);
});

test("a host's player that does not answer keeps the queue as it is", async (t) => {
  const server = await liveRoomServer({ player: "host-app", pollIntervalMs: 20 });
  t.after(server.close);
  const member = server.client({ token: tokens.bob });
  await join(member);

  // The host is not connected, so nobody can say what plays.
  assert.deepEqual(await add(member, trackUrl("waiting")), { added: true });
  server.liveRooms.start();
  const events = await eventsDuring(member, 200);
  const room = server.liveRooms.getRoom(ids.room);
  assert.deepEqual(room?.getQueue().map((track) => track.url), [trackUrl("waiting")]);
  assert.deepEqual(room?.getHistory(), []);
  assert.equal(events.includes("player:updatePlaybackState"), false);
});

test("enough votes skip the playing track", async (t) => {
  const server = await liveRoomServer();
  t.after(server.close);
  const host = server.client({ token: tokens.alice });
  const member = server.client({ token: tokens.bob });
  await join(host);
  await join(member);

  member.emit("queue:voteSkip", -1);
  await nextEvent(member, "queue:update");
  assert.deepEqual(server.remote.calls, []);
  host.emit("queue:voteSkip", -1);
  await nextEvent(member, "queue:update");
  assert.deepEqual(server.remote.calls, ["next"]);
});

test("the room's rules and the queue's size are enforced", async (t) => {
  const server = await liveRoomServer();
  t.after(server.close);
  server.rules.maxMusicPerUser = 2;
  const member = server.client({ token: tokens.bob });
  await join(member);

  assert.deepEqual(await add(member, "https://elsewhere.example/1"), {
    added: false,
    reason: "not-a-track",
  });
  assert.deepEqual(await add(member, trackUrl("missing")), {
    added: false,
    reason: "not-a-track",
  });
  assert.deepEqual(await add(member, trackUrl("long")), {
    added: false,
    reason: "too-long",
  });
  assert.deepEqual(await add(member, trackUrl("one")), { added: true });
  assert.deepEqual(await add(member, trackUrl("one")), {
    added: false,
    reason: "already-queued",
  });
  assert.deepEqual(await add(member, trackUrl("two")), { added: true });
  assert.deepEqual(await add(member, trackUrl("three")), {
    added: false,
    reason: "too-many-tracks",
  });

  // The host's change applies at once.
  server.rules.maxMusicPerUser = 3;
  assert.deepEqual(await add(member, trackUrl("three")), { added: true });
});

test("the queue holds at most 200 tracks", async (t) => {
  const server = await liveRoomServer();
  t.after(server.close);
  server.rules.maxMusicPerUser = 1000;
  const host = server.client({ token: tokens.alice });
  await join(host);
  const room = server.liveRooms.getRoom(ids.room);
  assert.ok(room);

  for (let index = 0; index < 200; index += 1) {
    assert.deepEqual(await room.add(trackUrl(`t${index}`), ids.alice), { added: true });
  }
  assert.deepEqual(await add(host, trackUrl("one-more")), {
    added: false,
    reason: "queue-full",
  });
});

test("members remove their own tracks, the host any", async (t) => {
  const server = await liveRoomServer();
  t.after(server.close);
  const host = server.client({ token: tokens.alice });
  const member = server.client({ token: tokens.bob });
  await join(host);
  await join(member);
  await add(host, trackUrl("hosts"));
  await add(member, trackUrl("members"));
  const room = server.liveRooms.getRoom(ids.room);
  const urls = () => room?.getQueue().map((track) => track.url);

  member.emit("queue:remove", 0);
  member.emit("queue:removeLink", trackUrl("hosts"));
  await eventsDuring(member, 100);
  assert.deepEqual(urls(), [trackUrl("hosts"), trackUrl("members")]);

  let update = nextEvent<RoomJSON>(member, "queue:update");
  member.emit("queue:removeLink", trackUrl("members"));
  assert.deepEqual((await update).queue.map((track) => track.url), [trackUrl("hosts")]);

  update = nextEvent<RoomJSON>(member, "queue:update");
  host.emit("queue:remove", 0);
  assert.deepEqual((await update).queue, []);
});

test("malformed events are ignored and the socket keeps working", async (t) => {
  const server = await liveRoomServer({ player: "host-app" });
  t.after(server.close);
  const host = server.client({ token: tokens.alice });
  await join(host);
  const any = host as unknown as {
    emit(event: string, ...args: unknown[]): void;
  };

  const malformed: [string, ...unknown[]][] = [
    ["queue:voteSkip", "not-a-number"],
    ["queue:voteSkip", 0.5],
    ["queue:voteSkip", 99],
    ["queue:voteSkip"],
    ["queue:remove", "0"],
    ["queue:remove", -1],
    ["queue:remove", 1e21],
    ["queue:remove", null],
    ["queue:add", 42],
    ["queue:add", "x".repeat(5000)],
    ["queue:add", trackUrl("fine"), ids.alice, "not-a-callback"],
    ["queue:removeLink", { url: trackUrl("fine") }],
    ["utils:search", "no callback"],
    ["utils:search", { text: "object" }, "not-a-callback"],
    ["player:setVolume", "loud"],
    ["player:setVolume", 1000],
    ["player:seekTo", -5],
    ["player:seekTo", "start"],
    ["player:playTrack", null],
    ["player:pauseRequest", "unsolicited"],
    ["player:playbackStateRequest", { data: { url: 1 }, error: null }],
    ["queue:get"],
    ["no:such-event", 1, 2, 3],
  ];
  for (const [event, ...args] of malformed) any.emit(event, ...args);
  await wait(100);

  assert.deepEqual(await search(host, "  "), []);
  assert.deepEqual(await search(host, "x".repeat(300)), []);
  // A handler that fails is logged, and the socket goes on.
  any.emit("utils:search", "explode", () => assert.fail("no result expected"));
  assert.equal((await search(host)).length, 1);
  assert.ok(host.connected);
});

test("a host's malformed playback state is never broadcast", async (t) => {
  const server = await liveRoomServer({ player: "host-app" });
  t.after(server.close);
  const host = server.client({ token: tokens.alice });
  const member = server.client({ token: tokens.bob });
  await join(host);
  await join(member);
  host.on("player:playbackStateRequest", () =>
    host.emit("player:playbackStateRequest", {
      error: null,
      data: {
        url: trackUrl("playing"),
        duration: 180000,
        currentTime: 1000,
        isPlaying: true,
        title: { injected: true },
        extra: "not a track field",
      },
    } as never)
  );

  const room = server.liveRooms.getRoom(ids.room);
  const update = nextEvent(member, "player:updatePlaybackState");
  await room?.updatePlaybackState();
  const state = (await update) as { data: Record<string, unknown> };
  assert.equal(state.data.title, "");
  assert.equal(state.data.url, trackUrl("playing"));
  assert.equal("extra" in state.data, false);
});

test("the host's player may only send secure links on to members", async (t) => {
  const server = await liveRoomServer({ player: "host-app" });
  t.after(server.close);
  const host = server.client({ token: tokens.alice });
  await join(host);
  const room = server.liveRooms.getRoom(ids.room);
  assert.ok(room);
  let state: Record<string, unknown> = {};
  host.on("player:playbackStateRequest", () =>
    host.emit("player:playbackStateRequest", {
      error: null,
      data: { duration: 180000, currentTime: 0, isPlaying: true, ...state },
    } as never)
  );
  const read = () => room.getRemote().getPlaybackState();

  state = { url: trackUrl("playing"), imgUrl: "http://tracker.example/pixel.gif" };
  const insecureImage = await read();
  assert.equal(insecureImage.data?.url, trackUrl("playing"));
  assert.equal(insecureImage.data?.imgUrl, "");

  for (const url of ["http://tracks.example/track/1", "javascript:alert(1)", "not a link"]) {
    state = { url, imgUrl: "https://tracks.example/cover.jpg" };
    assert.deepEqual(await read(), {
      data: null,
      error: "The host's player sent an invalid answer",
    });
  }
});

test("a member who left since joining can no longer change the room", async (t) => {
  const server = await liveRoomServer();
  t.after(server.close);
  const member = server.client({ token: tokens.bob });
  await join(member);
  server.members.set(ids.bob, { hasLeft: true, banned: false });

  const error = nextEvent(member, "room:error");
  member.emit("queue:add", trackUrl("late"));
  assert.equal(await error, "You are no longer in this room");
  await wait(50);
  assert.equal(member.connected, false);
  assert.deepEqual(server.liveRooms.getRoom(ids.room)?.getQueue(), []);
});

test("a member who left since joining can no longer remove their tracks", async (t) => {
  const server = await liveRoomServer();
  t.after(server.close);
  const member = server.client({ token: tokens.bob });
  await join(member);
  await add(member, trackUrl("mine"));
  server.members.set(ids.bob, { hasLeft: true, banned: false });

  const error = nextEvent(member, "room:error");
  member.emit("queue:remove", 0);
  assert.equal(await error, "You are no longer in this room");
  assert.equal(server.liveRooms.getRoom(ids.room)?.size(), 1);
});

test("ending the room tells its sockets and drops them", async (t) => {
  const server = await liveRoomServer();
  t.after(server.close);
  const member = server.client({ token: tokens.bob });
  await join(member);

  const ended = nextEvent(member, "room:end");
  const disconnected = nextEvent(member, "disconnect");
  const response = await server.app.inject({
    method: "POST",
    url: `/room/${ids.room}/end`,
    headers: bearer(tokens.alice),
  });
  assert.equal(response.statusCode, 204);
  await ended;
  assert.equal(await disconnected, "io server disconnect");
  assert.equal(server.liveRooms.getRoom(ids.room), null);

  const refused = await refusal(server.client({ token: tokens.bob }));
  assert.deepEqual(refused.data, { reason: "room-ended" });
});

test("a socket that floods events is disconnected", async (t) => {
  const server = await liveRoomServer();
  t.after(server.close);
  const member = server.client({ token: tokens.bob });
  await join(member);

  const disconnected = nextEvent(member, "disconnect");
  for (let index = 0; index < socketEventBudget.burst + 10; index += 1) {
    member.emit("queue:remove", 0);
  }
  assert.equal(await disconnected, "io server disconnect");
});

test("a visitor's room joins are limited", async (t) => {
  const server = await liveRoomServer();
  t.after(server.close);
  // One connection, kept open by a member, joining again and again: no new
  // handshake each time.
  const manager = server.manager();
  t.after(() => manager.engine?.close());
  await join(manager.socket(`/room/${ids.room}`, { auth: { token: tokens.bob } }));
  const socket: ClientSocket = manager.socket(
    "/room/00000000-0000-4000-8000-0000000000bb"
  );
  for (let index = 1; index < roomJoinLimit.max; index += 1) {
    const refused = await new Promise<unknown>((resolve) => {
      socket.once("connect_error", (error) => resolve((error as { data?: unknown }).data));
      socket.connect();
    });
    assert.deepEqual(refused, { reason: "signed-out" });
  }
  const limited = await refusal(socket);
  assert.equal(limited.data?.reason, "retry-later");
});

test("a visitor's handshakes are limited", async (t) => {
  const server = await liveRoomServer();
  t.after(server.close);
  const handshake = () =>
    fetch(`${server.url}/socket.io/?EIO=4&transport=polling`).then(
      async (response) => {
        await response.body?.cancel();
        return response.status;
      }
    );

  for (let index = 0; index < socketHandshakeLimit.max; index += 1) {
    assert.equal(await handshake(), 200);
  }
  assert.equal(await handshake(), 403);
});

/** Answers every playback state request of the host's player, as the app does. */
function answerPlaybackState(host: ClientSocket) {
  const answers = { count: 0 };
  host.on("player:playbackStateRequest", () => {
    answers.count += 1;
    host.emit("player:playbackStateRequest", {
      error: null,
      data: {
        url: trackUrl("playing"),
        duration: 180000,
        currentTime: 1000,
        isPlaying: true,
      },
    } as never);
  });
  return answers;
}

test("the host's player answers every request the room sends, at no cost to the host", async (t) => {
  const server = await liveRoomServer({ player: "host-app" });
  t.after(server.close);
  const host = server.client({ token: tokens.alice });
  await join(host);
  const answers = answerPlaybackState(host);
  const room = server.liveRooms.getRoom(ids.room);
  assert.ok(room);

  // Members adding and removing tracks make the room ask the player what plays.
  const requests = socketEventBudget.burst * 3;
  for (let index = 0; index < requests; index += 1) {
    assert.deepEqual(await room.add(trackUrl("again"), ids.bob), { added: true });
    room.remove(room.getQueue()[0], { profileId: ids.bob, role: "member" });
  }
  assert.equal(answers.count, requests);
  assert.ok(host.connected);
});

test("answers the room did not ask for still cost the host", async (t) => {
  const server = await liveRoomServer({ player: "host-app" });
  t.after(server.close);
  const host = server.client({ token: tokens.alice });
  await join(host);

  const disconnected = nextEvent(host, "disconnect");
  for (let index = 0; index < socketEventBudget.burst + 10; index += 1) {
    host.emit("player:pauseRequest", { error: null } as never);
  }
  assert.equal(await disconnected, "io server disconnect");
});

test("requests waiting for the host's player are bounded, and leak no listener", async (t) => {
  const server = await liveRoomServer({ player: "host-app" });
  t.after(server.close);
  const host = server.client({ token: tokens.alice });
  await join(host);
  const warnings: Error[] = [];
  const recordWarning = (warning: Error) => warnings.push(warning);
  process.on("warning", recordWarning);
  t.after(() => process.off("warning", recordWarning));
  const remote = server.liveRooms.getRoom(ids.room)?.getRemote();
  assert.ok(remote);

  // The host's player never answers.
  const reads = Promise.all([1, 2, 3].map(() => remote.getPlaybackState()));
  const commands = Array.from({ length: MAX_PENDING_REQUESTS + 3 }, () =>
    remote.setVolume(50)
  );
  const busy = (await Promise.all(commands.slice(MAX_PENDING_REQUESTS - 1))).map(
    (response) => response.error
  );
  assert.deepEqual(busy, Array(4).fill("The host's player is busy"));
  host.disconnect();
  // The reads waited together, for one request.
  assert.deepEqual(
    (await reads).map((response) => response.error),
    Array(3).fill("The host's player disconnected")
  );
  await Promise.all(commands);
  await wait(10);
  assert.deepEqual(warnings, []);
});

test("a member's sockets share one event budget, and only the latest five stay", async (t) => {
  const server = await liveRoomServer();
  t.after(server.close);
  const sockets = Array.from({ length: MAX_SOCKETS_PER_PROFILE + 1 }, () =>
    server.client({ token: tokens.bob })
  );
  const [oldest, ...latest] = sockets;
  await join(oldest);
  const dropped = nextEvent(oldest, "room:error");
  for (const socket of latest) await join(socket);
  assert.equal(await dropped, "This room is open on too many of your devices");
  await wait(50);
  assert.equal(oldest.connected, false);
  assert.ok(latest.every((socket) => socket.connected));

  // Five searches a socket, all at once: the member's budget is one socket's.
  for (const socket of latest) {
    for (let index = 0; index < 10; index += 1) {
      socket.emit("utils:search", `query ${index}`, () => {});
    }
  }
  await wait(200);
  assert.ok(server.platform.searches.length <= socketEventBudget.burst + 1);
  assert.ok(latest.some((socket) => !socket.connected));

  // Another member keeps their own budget.
  const host = server.client({ token: tokens.alice });
  await join(host);
  assert.equal((await search(host)).length, 1);
});

test("a track the player refuses stays queued, and is not played again", async (t) => {
  const server = await liveRoomServer();
  t.after(server.close);
  // Spotify with no active device: nothing plays, and no track can start.
  server.remote.playing = null;
  server.remote.playTrackError = "No active device";
  const member = server.client({ token: tokens.bob });
  await join(member);
  const room = server.liveRooms.getRoom(ids.room);

  assert.deepEqual(await add(member, trackUrl("same")), { added: true });
  for (let index = 0; index < 5; index += 1) {
    assert.deepEqual(await add(member, trackUrl("same")), {
      added: false,
      reason: "already-queued",
    });
  }
  assert.deepEqual(server.remote.calls, [`playTrack ${trackUrl("same")}`]);
  assert.deepEqual(room?.getQueue().map((track) => track.url), [trackUrl("same")]);
  assert.deepEqual(room?.getHistory(), []);
});

test("a track the player refuses when the queue moves on gets one more try", async (t) => {
  const server = await liveRoomServer();
  t.after(server.close);
  server.remote.playTrackError = "Track unavailable";
  const host = server.client({ token: tokens.alice });
  await join(host);
  const room = server.liveRooms.getRoom(ids.room);
  assert.ok(room);
  await room.add(trackUrl("refused"), ids.bob);
  await room.add(trackUrl("next"), ids.bob);
  const urls = () => room.getQueue().map((track) => track.url);

  await room.playNext();
  assert.deepEqual(urls(), [trackUrl("refused"), trackUrl("next")]);
  await room.playNext();
  assert.deepEqual(urls(), [trackUrl("next")]);

  server.remote.playTrackError = null;
  await room.playNext();
  assert.deepEqual(urls(), []);
  assert.deepEqual(
    room.getHistory().map((track) => track.url),
    [trackUrl("next")]
  );
});

test("a track goes to the history once the player takes it", async (t) => {
  const server = await liveRoomServer();
  t.after(server.close);
  server.remote.playing = null;
  const member = server.client({ token: tokens.bob });
  await join(member);
  const room = server.liveRooms.getRoom(ids.room);

  assert.deepEqual(await add(member, trackUrl("first")), { added: true });
  assert.deepEqual(room?.getQueue(), []);
  assert.deepEqual(room?.getHistory().map((track) => track.url), [trackUrl("first")]);
  assert.deepEqual(server.liveRooms.playedTracks(ids.room), [
    { url: trackUrl("first"), addedBy: ids.bob },
  ]);
});

test("the played-tracks history keeps the latest tracks only", async (t) => {
  const server = await liveRoomServer();
  t.after(server.close);
  const host = server.client({ token: tokens.alice });
  await join(host);
  const room = server.liveRooms.getRoom(ids.room);
  assert.ok(room);

  for (let index = 0; index <= MAX_HISTORY_LENGTH; index += 1) {
    const url = trackUrl(`t${index}`);
    room.recordPlayed({
      id: url,
      url,
      title: `Track ${index}`,
      duration: 180_000,
      artistsName: "Artist",
      albumName: "Album",
      imgUrl: "",
      genres: [],
      addedBy: ids.bob,
      votes: [],
    });
  }
  const history = room.getHistory();
  assert.equal(history.length, MAX_HISTORY_LENGTH);
  assert.equal(history[0].url, trackUrl("t1"));
  assert.equal(history.at(-1)?.url, trackUrl(`t${MAX_HISTORY_LENGTH}`));
});

test("a member who left since joining can no longer search", async (t) => {
  const server = await liveRoomServer();
  t.after(server.close);
  const member = server.client({ token: tokens.bob });
  await join(member);
  server.members.set(ids.bob, { hasLeft: true, banned: false });

  const error = nextEvent(member, "room:error");
  member.emit("utils:search", "hello", () => assert.fail("no result expected"));
  assert.equal(await error, "You are no longer in this room");
  assert.deepEqual(server.platform.searches, []);
});

test("a member who left since joining cannot make the room look a link up", async (t) => {
  const server = await liveRoomServer();
  t.after(server.close);
  const member = server.client({ token: tokens.bob });
  await join(member);
  server.members.set(ids.bob, { hasLeft: true, banned: false });

  const error = nextEvent(member, "room:error");
  member.emit("queue:removeLink", trackUrl("not-queued"));
  assert.equal(await error, "You are no longer in this room");
  assert.deepEqual(server.platform.lookups, []);
});

test("leaving the room drops the member's sockets at once", async (t) => {
  const server = await liveRoomServer();
  t.after(server.close);
  const member = server.client({ token: tokens.bob });
  const otherDevice = server.client({ token: tokens.bob });
  const host = server.client({ token: tokens.alice });
  await join(member);
  await join(otherDevice);
  await join(host);

  const errors = Promise.all([member, otherDevice].map((socket) => nextEvent(socket, "room:error")));
  const response = await server.app.inject({
    method: "POST",
    url: `/room/${ids.room}/leave`,
    headers: bearer(tokens.bob),
  });
  assert.equal(response.statusCode, 204);
  assert.deepEqual(await errors, Array(2).fill("You are no longer in this room"));
  await wait(50);
  assert.equal(member.connected, false);
  assert.equal(otherDevice.connected, false);
  assert.ok(host.connected);
});

/** A client that reconnects on its own, sending the token it holds then. */
function reconnectingClient(server: LiveRoomServer, token: () => string) {
  return server.client(undefined, `/room/${ids.room}`, {
    reconnection: true,
    reconnectionDelay: 10,
    reconnectionDelayMax: 10,
    auth: (send: (auth: object) => void) => send({ token: token() }),
  });
}

test("a socket is verified again once its connection is old", async (t) => {
  const server = await liveRoomServer({ connectionAgeMs: 200 });
  t.after(server.close);
  const member = reconnectingClient(server, () => tokens.bob);
  await join(member);

  // The client reconnects on its own and is let in again.
  const reason = nextEvent(member, "disconnect");
  const rejoined = nextEvent<RoomJSON>(member, "queue:update", 2000);
  assert.equal(await reason, "transport close");
  assert.equal((await rejoined).currentActiveRoom, ids.room);

  // Signed out since: the next reconnection is refused.
  server.revoke(tokens.bob);
  const refused = await nextEvent<Error & { data?: unknown }>(member, "connect_error", 2000);
  assert.deepEqual(refused.data, { reason: "signed-out" });
  member.disconnect();
});

test("a banned member stays in the room no longer than a connection lasts", async (t) => {
  const server = await liveRoomServer({ connectionAgeMs: 200 });
  t.after(server.close);
  const member = reconnectingClient(server, () => tokens.bob);
  await join(member);

  server.members.set(ids.bob, { hasLeft: false, banned: true });
  const refused = await nextEvent<Error & { data?: unknown }>(member, "connect_error", 2000);
  assert.deepEqual(refused.data, { reason: "not-a-member" });
  member.disconnect();
});
