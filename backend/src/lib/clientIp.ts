import { normalizeIP } from "@fastify/rate-limit";
import { BlockList, isIP } from "node:net";
import type { FastifyRequest } from "fastify";

// In production the only peer is cloudflared, on the private Docker network.
// In development it is the developer's own machine.
const PRIVATE_NETWORKS =
  "127.0.0.0/8,10.0.0.0/8,172.16.0.0/12,192.168.0.0/16,::1/128,fc00::/7";

/**
 * Parses a comma-separated list of CIDR ranges, such as `172.18.0.0/16`, or
 * single addresses. Throws on anything else, so a typo cannot silently trust
 * nobody, or everybody.
 */
export function networksFrom(cidrs: string): BlockList {
  const networks = new BlockList();
  for (const cidr of cidrs.split(",").map((entry) => entry.trim())) {
    const [address, prefix, ...rest] = cidr.split("/");
    const family = isIP(address);
    const maxBits = family === 4 ? 32 : 128;
    const bits = prefix === undefined ? maxBits : Number(prefix);
    if (
      !family ||
      rest.length > 0 ||
      (prefix !== undefined && !/^\d+$/.test(prefix)) ||
      bits > maxBits
    ) {
      throw new Error(`Invalid CIDR range in TRUSTED_PROXY_CIDRS: "${cidr}"`);
    }
    networks.addSubnet(address, bits, family === 4 ? "ipv4" : "ipv6");
  }
  return networks;
}

/** The peers allowed to say who the visitor is. */
const trustedProxies = networksFrom(
  process.env.TRUSTED_PROXY_CIDRS || PRIVATE_NETWORKS
);

/** Unmaps `::ffff:192.0.2.1`, which is how a dual-stack socket shows an IPv4 peer. */
function unmapped(address: string) {
  const ipv4 = address.replace(/^::ffff:/i, "");
  return isIP(ipv4) === 4 ? ipv4 : address;
}

function isTrustedAddress(address: string | undefined) {
  if (!address) return false;
  const peer = unmapped(address);
  const family = isIP(peer);
  if (!family) return false;
  return trustedProxies.check(peer, family === 4 ? "ipv4" : "ipv6");
}

/**
 * Fastify's `trustProxy`: trusts exactly one hop, and only when that hop
 * connects from a trusted proxy address, so a client that reaches the server
 * directly cannot forge `X-Forwarded-*`.
 */
export function isTrustedProxy(address: string, hop: number) {
  return hop === 0 && isTrustedAddress(address);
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
    isTrustedAddress(request.socket.remoteAddress)
  ) {
    return fromCloudflare;
  }
  return request.ip;
}

/**
 * Who a rate limit counts: the visitor's IPv4 address, or the /64 their IPv6
 * address is in, since any home connection can pick addresses across its /64.
 */
export function visitorKey(request: FastifyRequest) {
  return normalizeIP(clientIp(request), 64);
}

/** What a raw Node request, such as a socket.io handshake, says about its sender. */
export type RawRequest = {
  headers: Record<string, string | string[] | undefined>;
  remoteAddress: string | undefined;
};

/**
 * `clientIp` for requests Fastify never sees, such as socket.io's handshakes.
 * It trusts the same single hop: through the trusted proxy, Cloudflare's
 * `CF-Connecting-IP`, then the last `X-Forwarded-For` entry, which is what
 * Fastify's `request.ip` reads; from anyone else, the peer address.
 */
export function rawClientIp({ headers, remoteAddress }: RawRequest) {
  const peer = remoteAddress ?? "";
  if (!isTrustedAddress(peer)) return peer;

  const fromCloudflare = headers["cf-connecting-ip"];
  if (typeof fromCloudflare === "string" && isIP(fromCloudflare)) {
    return fromCloudflare;
  }
  const forwardedFor = headers["x-forwarded-for"];
  const lastHop = (
    Array.isArray(forwardedFor) ? forwardedFor.join(",") : (forwardedFor ?? "")
  )
    .split(",")
    .at(-1)
    ?.trim();
  return lastHop && isIP(lastHop) ? lastHop : peer;
}

/** `visitorKey` for requests Fastify never sees. */
export function rawVisitorKey(request: RawRequest) {
  return normalizeIP(rawClientIp(request), 64);
}
