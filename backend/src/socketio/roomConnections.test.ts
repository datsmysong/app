import assert from "node:assert/strict";
import { test } from "node:test";
import { Manager } from "socket.io-client";
import { roomJoinLimit, socketHandshakeLimit } from "../lib/security";
import { ids, tokens } from "../testing/fakes";
import {
  type ClientSocket,
  join,
  type LiveRoomServer,
  liveRoomServer,
  nextEvent,
  refusal,
} from "../testing/sockets";

// How the server guards connections themselves, below any room.

const otherRoom = (index: number) =>
  `/room/00000000-0000-4000-8000-${index.toString(16).padStart(12, "0")}`;

/** One connection, from `address` as Cloudflare reports it, joining no room yet. */
function managerFrom(server: LiveRoomServer, address: string) {
  return new Manager(server.url, {
    transports: ["websocket"],
    reconnection: false,
    autoConnect: false,
    extraHeaders: { "cf-connecting-ip": address },
  });
}

function closed(manager: Manager, timeoutMs: number) {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`Still open after ${timeoutMs} ms`)),
      timeoutMs
    );
    manager.engine.once("close", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

/** Connects and resolves with why the server refused, without waiting for more. */
function refusedQuickly(socket: ClientSocket) {
  return new Promise<unknown>((resolve) => {
    socket.once("connect_error", (error) => resolve((error as { data?: unknown }).data));
    socket.connect();
  });
}

function opened(manager: Manager) {
  return new Promise<void>((resolve, reject) =>
    manager.open((error) => (error ? reject(error) : resolve()))
  );
}

test("the main namespace lets nobody in", async (t) => {
  const server = await liveRoomServer();
  t.after(server.close);

  for (const auth of [undefined, { token: tokens.bob }]) {
    const refused = await refusal(server.client(auth, "/"));
    assert.equal(refused.message, "Invalid namespace");
    assert.equal(refused.queueSeen, false);
  }
  assert.equal(server.liveRooms.getRoom(ids.room), null);
});

test("an event sent before joining any namespace closes the connection", async (t) => {
  const server = await liveRoomServer();
  t.after(server.close);
  const manager = managerFrom(server, "198.51.100.1");
  t.after(() => manager.engine?.close());
  await opened(manager);

  const done = closed(manager, 2000);
  // An event for the main namespace, which the connection never joined.
  manager.engine.write(`2${JSON.stringify(["utils:search", "hello"])}`);
  await done;
  assert.deepEqual(server.platform.searches, []);
});

test("a message over 64 KB closes the connection", async (t) => {
  const server = await liveRoomServer();
  t.after(server.close);
  const member = server.client({ token: tokens.bob });
  await join(member);

  const disconnected = nextEvent<string>(member, "disconnect");
  member.emit("utils:search", "x".repeat(70 * 1024), () => {});
  assert.match(await disconnected, /^transport /);
  assert.deepEqual(server.platform.searches, []);
});

test("namespaces nobody was let into do not stay in memory", async (t) => {
  const server = await liveRoomServer();
  t.after(server.close);

  for (let index = 1; index <= 20; index += 1) {
    const refused = await refusedQuickly(server.client({ token: tokens.bob }, otherRoom(index)));
    assert.deepEqual(refused, { reason: "not-a-member" });
  }
  const roomNamespaces = [...server.app.io._nsps.keys()].filter((name) =>
    name.startsWith("/room/")
  );
  assert.deepEqual(roomNamespaces, []);
});

test("handshakes are limited per address, not for everyone", async (t) => {
  const server = await liveRoomServer();
  t.after(server.close);
  const handshake = (address: string) =>
    fetch(`${server.url}/socket.io/?EIO=4&transport=polling`, {
      headers: { "cf-connecting-ip": address },
    }).then(async (response) => {
      await response.body?.cancel();
      return response.status;
    });

  for (let index = 0; index < socketHandshakeLimit.max; index += 1) {
    assert.equal(await handshake("198.51.100.1"), 200);
  }
  assert.equal(await handshake("198.51.100.1"), 403);
  assert.equal(await handshake("198.51.100.2"), 200);
});

test("room joins are limited per address, not for everyone", async (t) => {
  const server = await liveRoomServer();
  t.after(server.close);
  const crowded = managerFrom(server, "198.51.100.1");
  const elsewhere = managerFrom(server, "198.51.100.2");
  t.after(() => crowded.engine?.close());
  t.after(() => elsewhere.engine?.close());

  // One connection kept open by a member, joining again and again.
  await join(crowded.socket(`/room/${ids.room}`, { auth: { token: tokens.bob } }));
  const socket: ClientSocket = crowded.socket(otherRoom(1));
  for (let index = 1; index < roomJoinLimit.max; index += 1) {
    await refusedQuickly(socket);
  }
  const limited = await refusal(crowded.socket(otherRoom(2)));
  assert.equal(limited.data?.reason, "retry-later");

  const queue = await join(
    elsewhere.socket(`/room/${ids.room}`, { auth: { token: tokens.alice } })
  );
  assert.equal(queue.currentActiveRoom, ids.room);
});

test("a connection left with no room is closed", async (t) => {
  const server = await liveRoomServer();
  t.after(server.close);
  const manager = managerFrom(server, "198.51.100.1");
  t.after(() => manager.engine?.close());
  await join(manager.socket(`/room/${ids.room}`, { auth: { token: tokens.bob } }));

  // A client that leaves the room's namespace but keeps the connection open.
  const done = closed(manager, 12_000);
  manager.engine.write(`1/room/${ids.room},`);
  await done;
});
