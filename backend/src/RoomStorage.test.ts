import "./testing/env";
import assert from "node:assert/strict";
import { test } from "node:test";
import RoomStorage from "./RoomStorage";
import type { RoomCatalog } from "./socketio/roomCatalog";
import { ids } from "./testing/fakes";
import { defaultRules, FakePlatform } from "./testing/sockets";

test("a room closed while it opens stays closed", async () => {
  let reads = 0;
  let answer: () => void = () => {};
  const catalog: RoomCatalog = {
    async liveRoom() {
      reads += 1;
      if (reads === 1) await new Promise<void>((resolve) => (answer = resolve));
      return { serviceId: "fake", rules: defaultRules };
    },
    async memberCount() {
      return 2;
    },
  };
  const rooms = new RoomStorage({
    catalog,
    platformFor: () => new FakePlatform("server"),
  });

  const opening = rooms.open(ids.room);
  rooms.close(ids.room);
  answer();
  assert.deepEqual(await opening, { data: null, error: "Room not found" });
  assert.equal(rooms.getRoom(ids.room), null);

  const reopened = await rooms.open(ids.room);
  assert.equal(reads, 2);
  assert.equal(rooms.getRoom(ids.room), reopened.data);
});

test("members joining together share one live room", async () => {
  const catalog: RoomCatalog = {
    liveRoom: async () => ({ serviceId: "fake", rules: defaultRules }),
    memberCount: async () => 2,
  };
  const rooms = new RoomStorage({
    catalog,
    platformFor: () => new FakePlatform("server"),
  });
  const [first, second] = await Promise.all([
    rooms.open(ids.room),
    rooms.open(ids.room),
  ]);
  assert.ok(first.data);
  assert.equal(first.data, second.data);
});
