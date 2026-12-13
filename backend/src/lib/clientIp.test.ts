import assert from "node:assert/strict";
import { test } from "node:test";
import fastify from "fastify";
import {
  isTrustedProxy,
  networksFrom,
  rawClientIp,
  rawVisitorKey,
  visitorKey,
} from "./clientIp";

test("trusted proxies are read from CIDR ranges and single addresses", () => {
  const networks = networksFrom("172.18.0.0/16, 10.0.0.7,fd00::/8");
  assert.equal(networks.check("172.18.4.2", "ipv4"), true);
  assert.equal(networks.check("172.19.0.1", "ipv4"), false);
  assert.equal(networks.check("10.0.0.7", "ipv4"), true);
  assert.equal(networks.check("10.0.0.8", "ipv4"), false);
  assert.equal(networks.check("fd12::1", "ipv6"), true);
});

test("a malformed trusted proxy range stops the server", () => {
  for (const invalid of ["", "172.18.0.0/33", "172.18.0/16", "proxy", "10.0.0.0/8/1", "10.0.0.0/x"]) {
    assert.throws(() => networksFrom(invalid), /TRUSTED_PROXY_CIDRS/, invalid);
  }
});

test("a socket.io handshake's visitor is read like an HTTP request's", async () => {
  const app = fastify({ trustProxy: isTrustedProxy });
  app.get("/", (request) => ({ key: visitorKey(request) }));

  const cases: { remoteAddress: string; headers: Record<string, string> }[] = [
    // Straight from the internet: headers are the client's own words.
    { remoteAddress: "203.0.113.9", headers: {} },
    { remoteAddress: "203.0.113.9", headers: { "cf-connecting-ip": "198.51.100.1" } },
    { remoteAddress: "203.0.113.9", headers: { "x-forwarded-for": "198.51.100.1" } },
    // Through the trusted proxy.
    { remoteAddress: "172.18.0.2", headers: { "cf-connecting-ip": "198.51.100.1" } },
    { remoteAddress: "172.18.0.2", headers: { "x-forwarded-for": "10.9.9.9, 198.51.100.7" } },
    { remoteAddress: "172.18.0.2", headers: {} },
    // IPv6 visitors are counted by their /64.
    { remoteAddress: "172.18.0.2", headers: { "cf-connecting-ip": "2001:db8:1:2:aaaa::1" } },
    { remoteAddress: "2001:db8:1:2:bbbb::2", headers: {} },
    { remoteAddress: "::ffff:203.0.113.9", headers: {} },
  ];
  for (const { remoteAddress, headers } of cases) {
    const response = await app.inject({ url: "/", remoteAddress, headers });
    assert.equal(
      rawVisitorKey({ headers, remoteAddress }),
      response.json().key,
      JSON.stringify({ remoteAddress, headers })
    );
  }
  assert.equal(
    rawVisitorKey({ headers: {}, remoteAddress: "2001:db8:1:2:aaaa::1" }),
    rawVisitorKey({ headers: {}, remoteAddress: "2001:db8:1:2:ffff::9" })
  );
});

test("a handshake through the proxy with a malformed forwarded address counts as the proxy", () => {
  assert.equal(
    rawClientIp({
      headers: { "x-forwarded-for": "not-an-ip", "cf-connecting-ip": "nope" },
      remoteAddress: "172.18.0.2",
    }),
    "172.18.0.2"
  );
});
