import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { OneTimeStore } from "./oneTimeStore";

const scope = "scope";

test("an entry can be taken once", () => {
  const store = new OneTimeStore<string>({ ttlMs: 1000, capacity: 10 });
  const id = store.add("value", { scope });
  assert.equal(store.take(id, scope), "value");
  assert.equal(store.take(id, scope), null);
  assert.equal(store.take("unknown", scope), null);
});

test("ids are unguessable", () => {
  const store = new OneTimeStore<number>({ ttlMs: 1000, capacity: 10 });
  const ids = new Set([1, 2, 3].map((value) => store.add(value, { scope })));
  assert.equal(ids.size, 3);
  for (const id of ids) assert.match(id, /^[A-Za-z0-9_-]{43}$/);
});

test("another scope misses, and leaves the entry in place", () => {
  const store = new OneTimeStore<string>({ ttlMs: 1000, capacity: 10 });
  const id = store.add("value", { scope: "alice" });
  assert.equal(store.take(id, "mallory"), null);
  assert.equal(store.take(id, "alice"), "value");
});

test("an expired entry is gone, even when read", () => {
  let now = 0;
  const store = new OneTimeStore<string>({ ttlMs: 1000, capacity: 10, now: () => now });
  const id = store.add("value", { scope });
  now = 1000;
  assert.equal(store.take(id, scope), null);
  assert.equal(store.size, 0);
});

test("an expired entry leaves memory without being read", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const store = new OneTimeStore<string>({ ttlMs: 1000, capacity: 10 });
  store.add("tokens", { scope });
  t.mock.timers.tick(999);
  assert.equal(store.size, 1);
  t.mock.timers.tick(1);
  assert.equal(store.size, 0);
});

test("a full store forgets its oldest entries first", () => {
  const store = new OneTimeStore<string>({ ttlMs: 1000, capacity: 2 });
  const first = store.add("first", { scope });
  const second = store.add("second", { scope });
  const third = store.add("third", { scope });
  assert.equal(store.size, 2);
  assert.equal(store.take(first, scope), null);
  assert.equal(store.take(second, scope), "second");
  assert.equal(store.take(third, scope), "third");
});

test("a slot holds one entry: adding to it forgets the one it held", () => {
  const store = new OneTimeStore<string>({ ttlMs: 1000, capacity: 10 });
  const first = store.add("first", { scope, slot: "alice" });
  const other = store.add("other", { scope, slot: "bob" });
  const second = store.add("second", { scope, slot: "alice" });
  assert.equal(store.size, 2);
  assert.equal(store.take(first, scope), null);
  assert.equal(store.take(second, scope), "second");
  assert.equal(store.take(other, scope), "other");
  // A slot taken from is free again.
  store.add("third", { scope, slot: "alice" });
  assert.equal(store.size, 1);
});

test("the store's timers never hold the process open", () => {
  const setTimeoutSpy = mock.method(globalThis, "setTimeout");
  try {
    new OneTimeStore<string>({ ttlMs: 60_000, capacity: 10 }).add("value", { scope });
    const timer = setTimeoutSpy.mock.calls[0].result as NodeJS.Timeout;
    assert.equal(timer.hasRef(), false);
  } finally {
    setTimeoutSpy.mock.restore();
  }
});
