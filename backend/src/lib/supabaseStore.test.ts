import assert from "node:assert/strict";
import { test } from "node:test";
import { createClient } from "@supabase/supabase-js";
import type { Database } from "commons/database-types";
import { supabaseStore } from "./supabaseStore";

type Reply = { status: number; body?: unknown };
type Handler = (method: string, table: string, url: URL) => Reply;

/** A store over a fake PostgREST: `answer` decides each reply, `requests` records them. */
function storeAnswering(answer: Handler) {
  const requests: string[] = [];
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const table = url.pathname.replace("/rest/v1/", "");
    requests.push(`${method} ${table}`);
    const reply = answer(method, table, url);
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

test("a room whose code is taken leaves no settings behind", async () => {
  const { store, requests } = storeAnswering((method, table) => {
    if (table === "room_configurations" && method === "POST")
      return { status: 201, body: { id: "configuration" } };
    if (table === "rooms") return { status: 409, body: { code: "23505", message: "duplicate" } };
    return { status: 204 };
  });

  assert.deepEqual(await store.createRoom(newRoom), { outcome: "code-taken" });
  assert.deepEqual(requests, [
    "POST room_configurations",
    "POST rooms",
    "DELETE room_configurations",
  ]);
});

test("a room that fails to save leaves no settings behind", async () => {
  const { store, requests } = storeAnswering((method, table) => {
    if (table === "room_configurations" && method === "POST")
      return { status: 201, body: { id: "configuration" } };
    if (table === "rooms") return failure("XX000");
    return { status: 204 };
  });

  await assert.rejects(store.createRoom(newRoom), /Creating the room/);
  assert.deepEqual(requests.slice(-1), ["DELETE room_configurations"]);
});

test("a room whose host cannot join is undone", async () => {
  const { store, requests } = storeAnswering((method, table) => {
    if (method === "POST" && table === "room_configurations")
      return { status: 201, body: { id: "configuration" } };
    if (method === "POST" && table === "rooms")
      return { status: 201, body: { id: "room" } };
    if (method === "POST" && table === "room_users") return failure("XX000");
    return { status: 204 };
  });

  await assert.rejects(store.createRoom(newRoom), /Adding the host/);
  assert.deepEqual(requests.slice(-2), ["DELETE rooms", "DELETE room_configurations"]);
});

const track = { url: "https://open.spotify.com/track/a", addedBy: "member" };

test("ending a room claims it before saving its history", async (t) => {
  await t.test("an active room ends once", async () => {
    const { store, requests } = storeAnswering((method, table, url) => {
      if (method === "GET") return { status: 200, body: { code: "SOIREE" } };
      if (method === "PATCH") {
        assert.equal(url.searchParams.get("is_active"), "eq.true");
        return { status: 200, body: [{ id: "room" }] };
      }
      return { status: 201 };
    });

    assert.equal(await store.endRoom("room", [track]), "ended");
    assert.deepEqual(requests, ["GET rooms", "PATCH rooms", "POST room_history"]);
  });

  await t.test("a room already ended writes no history again", async () => {
    const { store, requests } = storeAnswering((method) =>
      method === "GET"
        ? { status: 200, body: { code: null } }
        : { status: 200, body: [] }
    );

    assert.equal(await store.endRoom("room", [track]), "already-ended");
    assert.deepEqual(requests, ["GET rooms", "PATCH rooms"]);
  });

  await t.test("a history that fails to save reopens the room", async () => {
    const reopened: string[] = [];
    const { store } = storeAnswering((method, table, url) => {
      if (method === "GET") return { status: 200, body: { code: "SOIREE" } };
      if (method === "PATCH" && url.searchParams.has("is_active"))
        return { status: 200, body: [{ id: "room" }] };
      if (method === "PATCH") {
        reopened.push(url.searchParams.get("id") ?? "");
        return { status: 204 };
      }
      return failure("XX000");
    });

    await assert.rejects(store.endRoom("room", [track]), /Saving the room history/);
    assert.deepEqual(reopened, ["eq.room"]);
  });
});
