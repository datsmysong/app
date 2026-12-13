import { randomBytes } from "node:crypto";

/** 256 random bits, URL-safe. */
export const randomToken = () => randomBytes(32).toString("base64url");

type Entry<T> = {
  value: T;
  scope: string;
  slot: string | undefined;
  expiresAt: number;
  timer: NodeJS.Timeout;
};

/**
 * Values kept in memory under unguessable ids, each readable once and only
 * for `ttlMs`. Production runs one backend process; a restart forgets every
 * entry, and the flow is retried.
 *
 * - An id opens its entry only together with the scope it was added with.
 *   Any other scope misses like an unknown id, and leaves the entry in place.
 * - A slot holds one entry: adding to it forgets the one it held.
 * - When full, the oldest entry makes room.
 * - An entry leaves memory when it expires, read or not.
 */
export class OneTimeStore<T> {
  private readonly entries = new Map<string, Entry<T>>();
  private readonly slots = new Map<string, string>();
  private readonly ttlMs: number;
  private readonly capacity: number;
  private readonly now: () => number;

  constructor({
    ttlMs,
    capacity,
    now = Date.now,
  }: {
    ttlMs: number;
    capacity: number;
    now?: () => number;
  }) {
    this.ttlMs = ttlMs;
    this.capacity = capacity;
    this.now = now;
  }

  /** Keeps `value` and returns the id it can be taken with, in `scope`. */
  add(value: T, { scope, slot }: { scope: string; slot?: string }): string {
    if (slot !== undefined) {
      const previous = this.slots.get(slot);
      if (previous !== undefined) this.forget(previous);
    }
    // Entries share one lifetime, so insertion order is expiry order.
    while (this.entries.size >= this.capacity) {
      this.forget(this.entries.keys().next().value as string);
    }
    const id = randomToken();
    const timer = setTimeout(() => this.forget(id), this.ttlMs);
    timer.unref();
    this.entries.set(id, {
      value,
      scope,
      slot,
      expiresAt: this.now() + this.ttlMs,
      timer,
    });
    if (slot !== undefined) this.slots.set(slot, id);
    return id;
  }

  /** The value kept under `id` in `scope`, which is then forgotten. */
  take(id: string, scope: string): T | null {
    const entry = this.entries.get(id);
    if (!entry) return null;
    if (entry.expiresAt <= this.now()) {
      this.forget(id);
      return null;
    }
    if (entry.scope !== scope) return null;
    this.forget(id);
    return entry.value;
  }

  get size() {
    return this.entries.size;
  }

  private forget(id: string) {
    const entry = this.entries.get(id);
    if (!entry) return;
    clearTimeout(entry.timer);
    this.entries.delete(id);
    if (entry.slot !== undefined && this.slots.get(entry.slot) === id) {
      this.slots.delete(entry.slot);
    }
  }
}
