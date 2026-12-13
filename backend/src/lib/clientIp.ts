import { BlockList, isIP } from "node:net";
import type { FastifyRequest } from "fastify";

// In production the only peer is cloudflared, on the private Docker network.
// In development it is the developer's own machine.
const privateNetworks = new BlockList();
privateNetworks.addSubnet("127.0.0.0", 8, "ipv4");
privateNetworks.addSubnet("10.0.0.0", 8, "ipv4");
privateNetworks.addSubnet("172.16.0.0", 12, "ipv4");
privateNetworks.addSubnet("192.168.0.0", 16, "ipv4");
privateNetworks.addAddress("::1", "ipv6");
privateNetworks.addSubnet("fc00::", 7, "ipv6");

function isPrivateAddress(address: string | undefined) {
  if (!address) return false;
  const ipv4 = address.replace(/^::ffff:/i, "");
  if (isIP(ipv4) === 4) return privateNetworks.check(ipv4, "ipv4");
  return isIP(address) === 6 && privateNetworks.check(address, "ipv6");
}

/**
 * Fastify's `trustProxy`: trusts exactly one hop, and only when that hop
 * connects from a private address, so a client that reaches the server
 * directly cannot forge `X-Forwarded-*`.
 */
export function isTrustedProxy(address: string, hop: number) {
  return hop === 0 && isPrivateAddress(address);
}

/**
 * The visitor's address. Cloudflare sends it in `CF-Connecting-IP`, the
 * header its docs recommend over `X-Forwarded-For`; it is only believed when
 * it comes through the trusted proxy.
 */
export function clientIp(request: FastifyRequest) {
  const fromCloudflare = request.headers["cf-connecting-ip"];
  if (
    typeof fromCloudflare === "string" &&
    isIP(fromCloudflare) &&
    isPrivateAddress(request.socket.remoteAddress)
  ) {
    return fromCloudflare;
  }
  return request.ip;
}
