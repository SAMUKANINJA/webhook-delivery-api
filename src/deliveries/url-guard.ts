import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";

const blocked = new BlockList();
// Loopback, private, link-local (cloud metadata), CGNAT and other non-public ranges.
for (const [net, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 4],
] as const) {
  blocked.addSubnet(net, prefix, "ipv4");
}
for (const [net, prefix] of [
  ["::1", 128],
  ["::", 128],
  ["fc00::", 7],
  ["fe80::", 10],
] as const) {
  blocked.addSubnet(net, prefix, "ipv6");
}

export function isPrivateAddress(ip: string): boolean {
  const family = isIP(ip);
  if (family === 0) return true;
  // IPv4-mapped IPv6 (::ffff:10.0.0.1) is judged by its IPv4 part. A /96 rule for it
  // would also match every plain IPv4 address in Node's BlockList.
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return isPrivateAddress(mapped[1]);
  return blocked.check(ip, family === 4 ? "ipv4" : "ipv6");
}

export interface UrlPolicy {
  allowPrivateUrls: boolean;
  allowInsecureUrls: boolean;
}

/**
 * Rejects URLs that could be used for server-side request forgery.
 * Runs when an endpoint is saved and again before every request,
 * because DNS can change in between.
 */
export async function assertSafeUrl(raw: string, policy: UrlPolicy, resolve = defaultResolve): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new UnsafeUrlError("Not a valid URL");
  }
  if (url.protocol !== "https:" && !(policy.allowInsecureUrls && url.protocol === "http:")) {
    throw new UnsafeUrlError("Endpoint URLs must use https");
  }
  if (url.username || url.password) throw new UnsafeUrlError("URLs with credentials are not allowed");
  if (policy.allowPrivateUrls) return url;

  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = isIP(host) ? [host] : await resolve(host);
  if (addresses.length === 0) throw new UnsafeUrlError("Host does not resolve");
  if (addresses.some(isPrivateAddress)) throw new UnsafeUrlError("Endpoint URLs must point to a public address");
  return url;
}

async function defaultResolve(host: string): Promise<string[]> {
  try {
    return (await lookup(host, { all: true })).map((a) => a.address);
  } catch {
    return [];
  }
}

export class UnsafeUrlError extends Error {}
