import { randomBytes } from "node:crypto";

/** 256 random bits, URL-safe. */
export const randomToken = () => randomBytes(32).toString("base64url");

/**
 * Values kept in memory under unguessable ids, each readable once and only
 * for `ttlMs`. When full, the oldest entry makes room. Production runs one
 * backend process; a restart forgets every entry, and the flow is retried.
 */
export class OneTimeStore<T> {
  private readonly entries = new Map<string, { value: T; expiresAt: number }>();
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

  /** Keeps `value` and returns the id it can be taken with. */
  add(value: T): string {
    this.dropExpired();
    // Entries share one lifetime, so insertion order is expiry order.
    while (this.entries.size >= this.capacity) {
      const oldest = this.entries.keys().next().value as string;
      this.entries.delete(oldest);
    }
    const id = randomToken();
    this.entries.set(id, { value, expiresAt: this.now() + this.ttlMs });
    return id;
  }

  /** The value kept under `id`, which is forgotten whatever the caller does next. */
  take(id: string): T | null {
    const entry = this.entries.get(id);
    this.entries.delete(id);
    if (!entry || entry.expiresAt <= this.now()) return null;
    return entry.value;
  }

  get size() {
    return this.entries.size;
  }

  private dropExpired() {
    for (const [id, entry] of this.entries) {
      if (entry.expiresAt > this.now()) return;
      this.entries.delete(id);
    }
  }
}
