import assert from "node:assert/strict";
import { Writable } from "node:stream";
import { test } from "node:test";
import { fakeNetwork } from "../testing/fakeNetwork";
import { testApp } from "../testing/fakes";
import { loggableUrl, withoutRequestQuery } from "./loggableUrl";

/** Everything the app logs, at every level. */
function loggedLines() {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk, _encoding, done) {
      lines.push(...String(chunk).trim().split("\n"));
      done();
    },
  });
  return { lines, logger: { level: "trace", stream } };
}

const secrets = ["sign-in-code", "link-state", "link-id", "evil.example", "datsmysong.test"];

test("request logs keep no query string, on any route", async (t) => {
  fakeNetwork(t, {});
  const { lines, logger } = loggedLines();
  const { app } = testApp({ logger });
  const urls = [
    `/auth/callback?code=sign-in-code&redirect_url=${encodeURIComponent("https://datsmysong.test")}`,
    "/auth/callback/bind/spotify?code=sign-in-code&state=link-state",
    "/?code=sign-in-code&state=link-state",
    "/auth/redirection?redirect_url=https://evil.example",
    // Unknown routes are logged by another part of Fastify.
    "/no-such-route?link=link-id",
  ];
  for (const url of urls) await app.inject({ url });
  await app.inject({ method: "POST", url: "/auth/link/complete?link=link-id", payload: {} });

  assert.ok(lines.length >= urls.length * 2);
  assert.ok(lines.some((line) => line.includes("/auth/callback/bind/spotify?[redacted]")));
  assert.ok(lines.some((line) => line.includes("/no-such-route?[redacted] not found")));
  for (const line of lines) {
    for (const secret of secrets) assert.doesNotMatch(line, new RegExp(secret), line);
  }
});

test("a URL without a query string is logged as it is", () => {
  assert.equal(loggableUrl("/rooms/create"), "/rooms/create");
  assert.equal(loggableUrl("/?"), "/?[redacted]");
  assert.equal(loggableUrl(undefined), undefined);
});

test("Sentry events leave the request's query string out", () => {
  const event = withoutRequestQuery({
    request: {
      url: "https://api.datsmysong.app/auth/callback?code=sign-in-code&redirect_url=x",
      query_string: "code=sign-in-code&redirect_url=x",
      method: "GET",
    },
  });
  assert.deepEqual(event.request, {
    url: "https://api.datsmysong.app/auth/callback?[redacted]",
    method: "GET",
  });
  const withoutRequest = { message: "no request", request: undefined };
  assert.deepEqual(withoutRequestQuery(withoutRequest), withoutRequest);
});
