import assert from "node:assert/strict";
import { test } from "node:test";
import { createClient } from "@supabase/supabase-js";
import type { Database } from "commons/database-types";
import { supabaseStore } from "./supabaseStore";

type Reply = { status: number; body?: unknown };
type Handler = (method: string, table: string, url: URL, body: unknown) => Reply;

/** A store over a fake PostgREST: `answer` decides each reply, `requests` records them. */
function storeAnswering(answer: Handler) {
  const requests: string[] = [];
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const table = url.pathname.replace("/rest/v1/", "");
    requests.push(`${method} ${table}`);
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    const reply = answer(method, table, url, body);
    return new Response(
      reply.body === undefined ? null : JSON.stringify(reply.body),
      { status: reply.status, headers: { "content-type": "application/json" } }
    );
  }) as typeof globalThis.fetch;
  const db = createClient<Database>("http://127.0.0.1:9", "service-role", {
    global: { fetch },
  });
  return { store: supabaseStore(db), requests };
}

const failure = (code: string) => ({
  status: 500,
  body: { code, message: "failed", details: null, hint: null },
});

const newRoom = {
  name: "Soirée",
  code: "SOIREE",
  serviceId: "service",
  hostProfileId: "host",
  voteSkipping: true,
  voteSkippingPercentage: 70,
  maxMusicPerUser: 5,
  maxMusicDuration: 300,
};

const knownService = (table: string): Reply | null =>
  table === "streaming_services"
    ? { status: 200, body: [{ service_id: "service" }] }
    : null;

test("a room for an unknown streaming service writes nothing", async () => {
  const { store, requests } = storeAnswering(() => ({ status: 200, body: [] }));

  assert.deepEqual(await store.createRoom(newRoom), { outcome: "unknown-service" });
  assert.deepEqual(requests, ["GET streaming_services"]);
});

test("a room whose code is taken leaves no settings behind", async () => {
  const { store, requests } = storeAnswering((method, table) => {
    if (table === "streaming_services") return knownService(table)!;
    if (table === "room_configurations" && method === "POST")
      return { status: 201, body: { id: "configuration" } };
    if (table === "rooms") return { status: 409, body: { code: "23505", message: "duplicate" } };
    return { status: 204 };
  });

  assert.deepEqual(await store.createRoom(newRoom), { outcome: "code-taken" });
  assert.deepEqual(requests, [
    "GET streaming_services",
    "POST room_configurations",
    "POST rooms",
    "DELETE room_configurations",
  ]);
});

test("a room that fails to save leaves no settings behind", async () => {
  const { store, requests } = storeAnswering((method, table) => {
    if (table === "streaming_services") return knownService(table)!;
    if (table === "room_configurations" && method === "POST")
      return { status: 201, body: { id: "configuration" } };
    if (table === "rooms") return failure("XX000");
    return { status: 204 };
  });

  await assert.rejects(store.createRoom(newRoom), /Creating the room/);
  assert.deepEqual(requests.slice(-1), ["DELETE room_configurations"]);
});

const roomWhoseHostCannotJoin =
  (onUndo: Reply) => (method: string, table: string) => {
    if (table === "streaming_services") return knownService(table)!;
    if (method === "POST" && table === "room_configurations")
      return { status: 201, body: { id: "configuration" } };
    if (method === "POST" && table === "rooms")
      return { status: 201, body: { id: "room" } };
    if (method === "POST" && table === "room_users") return failure("XX000");
    if (method === "DELETE" && table === "rooms") return onUndo;
    return { status: 204 };
  };

test("a room whose host cannot join is undone", async () => {
  const { store, requests } = storeAnswering(roomWhoseHostCannotJoin({ status: 204 }));

  await assert.rejects(store.createRoom(newRoom), /Adding the host/);
  assert.deepEqual(requests.slice(-2), ["DELETE rooms", "DELETE room_configurations"]);
});

test("a room whose host cannot join, and that cannot be deleted, frees its code", async () => {
  const closed: unknown[] = [];
  const answer = roomWhoseHostCannotJoin(failure("XX000"));
  const { store, requests } = storeAnswering((method, table, url, body) => {
    if (method === "PATCH" && table === "rooms") closed.push(body);
    return answer(method, table);
  });

  await assert.rejects(store.createRoom(newRoom), /Adding the host/);
  assert.deepEqual(requests.slice(-2), ["DELETE rooms", "PATCH rooms"]);
  assert.partialDeepStrictEqual(closed, [{ code: null, is_active: false }]);
});

const member = "00000000-0000-4000-8000-000000000b0b";
const track = { url: "https://open.spotify.com/track/a", addedBy: member };

const claimingRoom = (method: string, url: URL) =>
  method === "PATCH" && url.searchParams.get("is_active") === "eq.true";

test("ending a room claims it before saving its history", async (t) => {
  await t.test("an active room ends once", async () => {
    const { store, requests } = storeAnswering((method, table, url) => {
      if (claimingRoom(method, url)) return { status: 200, body: [{ id: "room" }] };
      if (table === "profile") return { status: 200, body: [{ id: member }] };
      return { status: 201 };
    });

    assert.deepEqual(await store.endRoom("room", [track]), { outcome: "ended" });
    assert.deepEqual(requests, ["PATCH rooms", "GET profile", "POST room_history"]);
  });

  await t.test("a room already ended writes no history again", async () => {
    const { store, requests } = storeAnswering(() => ({ status: 200, body: [] }));

    assert.deepEqual(await store.endRoom("room", [track]), {
      outcome: "already-ended",
    });
    assert.deepEqual(requests, ["PATCH rooms"]);
  });

  await t.test("a track added by an id that is no profile is kept, by nobody", async () => {
    const history: unknown[] = [];
    const { store } = storeAnswering((method, table, url, body) => {
      if (claimingRoom(method, url)) return { status: 200, body: [{ id: "room" }] };
      if (table === "profile") {
        assert.equal(
          url.searchParams.get("id"),
          `in.(${member},00000000-0000-4000-8000-00000000dead)`
        );
        return { status: 200, body: [{ id: member }] };
      }
      history.push(...(body as unknown[]));
      return { status: 201 };
    });

    const ending = await store.endRoom("room", [
      track,
      { url: "https://open.spotify.com/track/b", addedBy: "made-up" },
      {
        url: "https://open.spotify.com/track/c",
        addedBy: "00000000-0000-4000-8000-00000000dead",
      },
    ]);
    assert.deepEqual(ending, { outcome: "ended" });
    assert.deepEqual(
      history.map((row) => (row as { profile_id: string | null }).profile_id),
      [member, null, null]
    );
  });

  await t.test("a history that fails to save leaves the room ended", async () => {
    const { store, requests } = storeAnswering((method, table, url) => {
      if (claimingRoom(method, url)) return { status: 200, body: [{ id: "room" }] };
      if (table === "profile") return { status: 200, body: [{ id: member }] };
      return failure("23503");
    });

    const ending = await store.endRoom("room", [track]);
    assert.equal(ending.outcome, "ended-without-history");
    assert.match(
      ending.outcome === "ended-without-history" ? ending.error.message : "",
      /Saving the room history/
    );
    assert.deepEqual(requests, ["PATCH rooms", "GET profile", "POST room_history"]);
  });
});
