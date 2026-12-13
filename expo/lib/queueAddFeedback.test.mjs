import assert from "node:assert/strict";
import { test } from "node:test";

// Node runs the module as TypeScript; the app's linter cannot parse it from
// a JavaScript file, so it is loaded at run time.
const { queueAddFeedback } = await import("./queueAddFeedback.ts");

const reasons = [
  "too-long",
  "too-many-tracks",
  "already-queued",
  "queue-full",
  "not-a-track",
  "unavailable",
];

test("an added track needs no message", () => {
  assert.deepEqual(queueAddFeedback(null, { added: true }), { added: true });
});

test("each refusal has its own message", () => {
  const messages = reasons.map((reason) => {
    const feedback = queueAddFeedback(null, { added: false, reason });
    assert.equal(feedback.added, false);
    assert.ok(feedback.message.length > 0, reason);
    return feedback.message;
  });
  assert.equal(new Set(messages).size, reasons.length);
});

test("a refusal this app does not know yet still says something", () => {
  const feedback = queueAddFeedback(null, {
    added: false,
    reason: "new-rule",
  });
  assert.equal(
    feedback.message,
    queueAddFeedback(null, { added: false, reason: "unavailable" }).message
  );
});

test("no answer from the server asks to check the connection", () => {
  const feedback = queueAddFeedback(
    new Error("operation has timed out"),
    undefined
  );
  assert.equal(feedback.added, false);
  assert.match(feedback.message, /connexion/);
});
