import assert from "node:assert/strict";
import { test } from "node:test";
import { fixedWindowLimiter, tokenBucket } from "./security";

test("a fixed window counts each key until the window turns", () => {
  let now = 0;
  const allow = fixedWindowLimiter({ max: 2, windowMs: 60_000 }, () => now);
  assert.deepEqual(allow("a"), { allowed: true });
  assert.deepEqual(allow("a"), { allowed: true });
  now = 15_000;
  assert.deepEqual(allow("a"), { allowed: false, retryAfterSeconds: 45 });
  assert.deepEqual(allow("b"), { allowed: true });
  now = 60_000;
  assert.deepEqual(allow("a"), { allowed: true });
});

test("a token bucket allows a burst, then its refill rate", () => {
  let now = 0;
  const bucket = tokenBucket({ burst: 3, perSecond: 2 }, () => now);
  assert.deepEqual([bucket.take(), bucket.take(), bucket.take(), bucket.take()], [true, true, true, false]);
  now = 499;
  assert.equal(bucket.take(), false);
  now = 500;
  assert.equal(bucket.take(), true);
  now = 60_000;
  assert.deepEqual([bucket.take(), bucket.take(), bucket.take(), bucket.take()], [true, true, true, false]);
});
