import { lookup } from "node:dns/promises";
import net from "node:net";

export class BlockedAddressError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BlockedAddressError";
  }
}

export type HostnameResolver = (hostname: string) => Promise<string[]>;

export interface AddressPolicy {
  allowPrivateNetwork?: boolean;
  resolveHostname?: HostnameResolver;
}

export async function assertFetchableUrl(url: URL, policy: AddressPolicy = {}): Promise<void> {
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new BlockedAddressError(`Only http and https URLs can be fetched: ${url.protocol}//`);
  }
  if (url.username || url.password) {
    throw new BlockedAddressError("URLs carrying inline credentials are refused.");
  }
  if (policy.allowPrivateNetwork) return;

  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = net.isIP(hostname)
    ? [hostname]
    : await (policy.resolveHostname ?? resolveHostnameWithSystemDns)(hostname);
  if (!addresses.length) throw new BlockedAddressError(`Host did not resolve: ${url.hostname}`);
  for (const address of addresses) {
    const reason = blockedAddressReason(address);
    if (reason) throw new BlockedAddressError(`Refused to fetch ${url.hostname}: it resolves to ${address}, ${reason}.`);
  }
}

async function resolveHostnameWithSystemDns(hostname: string): Promise<string[]> {
  return (await lookup(hostname, { all: true })).map((entry) => entry.address);
}

export function blockedAddressReason(address: string): string | undefined {
  const version = net.isIP(address);
  if (!version) return "which is not a valid IP address";
  return blockedNetworks.find(({ blockList }) => blockList.check(address, version === 4 ? "ipv4" : "ipv6"))?.reason;
}

const blockedNetworks = ([
  ["0.0.0.0", 8, "ipv4", "an unspecified address"],
  ["127.0.0.0", 8, "ipv4", "a loopback address"],
  ["10.0.0.0", 8, "ipv4", "a private network address"],
  ["172.16.0.0", 12, "ipv4", "a private network address"],
  ["192.168.0.0", 16, "ipv4", "a private network address"],
  ["169.254.0.0", 16, "ipv4", "a link-local address (cloud instance metadata lives here)"],
  ["100.64.0.0", 10, "ipv4", "a carrier-grade NAT address"],
  ["192.0.0.0", 24, "ipv4", "a reserved address"],
  ["192.0.2.0", 24, "ipv4", "a reserved address"],
  ["224.0.0.0", 3, "ipv4", "a multicast or reserved address"],
  ["::", 128, "ipv6", "an unspecified address"],
  ["::1", 128, "ipv6", "a loopback address"],
  ["fc00::", 7, "ipv6", "a unique local address"],
  ["fe80::", 10, "ipv6", "a link-local address"],
  ["ff00::", 8, "ipv6", "a multicast address"]
] as const).map(([subnet, prefix, family, reason]) => {
  const blockList = new net.BlockList();
  blockList.addSubnet(subnet, prefix, family);
  return { blockList, reason };
});
