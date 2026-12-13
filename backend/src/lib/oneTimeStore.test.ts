import assert from "node:assert/strict";
import { test } from "node:test";
import { OneTimeStore } from "./oneTimeStore";

test("an entry can be taken once", () => {
  const store = new OneTimeStore<string>({ ttlMs: 1000, capacity: 10 });
  const id = store.add("value");
  assert.equal(store.take(id), "value");
  assert.equal(store.take(id), null);
  assert.equal(store.take("unknown"), null);
});

test("ids are unguessable", () => {
  const store = new OneTimeStore<number>({ ttlMs: 1000, capacity: 10 });
  const ids = new Set([store.add(1), store.add(2), store.add(3)]);
  assert.equal(ids.size, 3);
  for (const id of ids) assert.match(id, /^[A-Za-z0-9_-]{43}$/);
});

test("an expired entry is gone, even when read", () => {
  let now = 0;
  const store = new OneTimeStore<string>({ ttlMs: 1000, capacity: 10, now: () => now });
  const id = store.add("value");
  now = 1000;
  assert.equal(store.take(id), null);
  assert.equal(store.size, 0);
});

test("a full store forgets its oldest entries first", () => {
  let now = 0;
  const store = new OneTimeStore<string>({ ttlMs: 1000, capacity: 2, now: () => now });
  const first = store.add("first");
  now = 1;
  const second = store.add("second");
  const third = store.add("third");
  assert.equal(store.size, 2);
  assert.equal(store.take(first), null);
  assert.equal(store.take(second), "second");
  assert.equal(store.take(third), "third");
});

test("adding sweeps expired entries", () => {
  let now = 0;
  const store = new OneTimeStore<string>({ ttlMs: 1000, capacity: 10, now: () => now });
  store.add("old");
  store.add("old too");
  now = 2000;
  store.add("new");
  assert.equal(store.size, 1);
});
