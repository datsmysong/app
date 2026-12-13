import assert from "node:assert/strict";
import { test } from "node:test";
import { networksFrom } from "./clientIp";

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
