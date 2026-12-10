import { BlockList, isIP } from 'node:net';

import { isCloudMetadataAddress } from '~/server/util/cloud-metadata-address';

export type AddressClass = 'public' | 'private' | 'forbidden';

export type AddressPolicy = (address: string) => boolean;

type Subnet = readonly [network: string, prefix: number];

// Ranges from the IANA IPv4 / IPv6 Special-Purpose Address Registries.
// IPv4 and IPv6 ranges live in separate lists: a BlockList that holds an IPv6
// subnet such as ::ffff:0:0/96 also matches plain IPv4 input.

const FORBIDDEN_IPV4: readonly Subnet[] = [
  ['0.0.0.0', 8], // "this network", includes the unspecified 0.0.0.0
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local
  ['192.0.0.0', 24], // IETF protocol assignments
  ['192.0.2.0', 24], // documentation (TEST-NET-1)
  ['192.88.99.0', 24], // deprecated 6to4 relay anycast
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // documentation (TEST-NET-2)
  ['203.0.113.0', 24], // documentation (TEST-NET-3)
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved, includes the limited broadcast 255.255.255.255
];

const PRIVATE_IPV4: readonly Subnet[] = [
  ['10.0.0.0', 8],
  ['100.64.0.0', 10], // shared address space (CGNAT)
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
];

const FORBIDDEN_IPV6: readonly Subnet[] = [
  ['::', 128], // unspecified
  ['::1', 128], // loopback
  ['::', 96], // IPv4-compatible (deprecated)
  ['::ffff:0:0:0', 96], // IPv4-translated
  ['64:ff9b::', 96], // NAT64 well-known prefix
  ['64:ff9b:1::', 48], // NAT64 local-use prefix
  ['100::', 64], // discard-only
  ['2001::', 23], // IETF protocol assignments, includes Teredo 2001::/32
  ['2001:db8::', 32], // documentation
  ['2002::', 16], // 6to4
  ['3fff::', 20], // documentation
  ['fe80::', 10], // link-local
  ['ff00::', 8], // multicast
];

const PRIVATE_IPV6: readonly Subnet[] = [
  ['fc00::', 7], // unique local
];

const toBlockList = (
  subnets: readonly Subnet[],
  type: 'ipv4' | 'ipv6',
): BlockList => {
  const list = new BlockList();
  for (const [network, prefix] of subnets) {
    list.addSubnet(network, prefix, type);
  }
  return list;
};

const forbiddenIPv4 = toBlockList(FORBIDDEN_IPV4, 'ipv4');
const privateIPv4 = toBlockList(PRIVATE_IPV4, 'ipv4');
const forbiddenIPv6 = toBlockList(FORBIDDEN_IPV6, 'ipv6');
const privateIPv6 = toBlockList(PRIVATE_IPV6, 'ipv6');
const ipv4Mapped = toBlockList([['::ffff:0:0', 96]], 'ipv6');
const globalUnicast = toBlockList([['2000::', 3]], 'ipv6');

/**
 * Classify an IP address as returned by DNS or as the bare hostname of a URL
 * (without brackets). Anything that is not an IP address is 'forbidden'.
 */
export const classifyAddress = (address: string): AddressClass => {
  const family = isIP(address);
  if (family === 0) return 'forbidden';

  // Before the private check: some metadata addresses sit inside private
  // ranges (see research.md, 公開アドレスの判定と接続)
  if (isCloudMetadataAddress(address)) return 'forbidden';

  if (family === 4 || ipv4Mapped.check(address, 'ipv6')) {
    // BlockList checks IPv4-mapped IPv6 input against IPv4 subnets
    const type = family === 4 ? 'ipv4' : 'ipv6';
    if (forbiddenIPv4.check(address, type)) return 'forbidden';
    if (privateIPv4.check(address, type)) return 'private';
    return 'public';
  }

  if (forbiddenIPv6.check(address, 'ipv6')) return 'forbidden';
  if (privateIPv6.check(address, 'ipv6')) return 'private';
  // After the private check, because fc00::/7 is outside 2000::/3
  if (!globalUnicast.check(address, 'ipv6')) return 'forbidden';
  return 'public';
};

export const createAddressPolicy = (options: {
  readonly allowPrivateAddresses: boolean;
}): AddressPolicy => {
  const { allowPrivateAddresses } = options;
  return (address) => {
    const addressClass = classifyAddress(address);
    if (addressClass === 'public') return true;
    if (addressClass === 'private') return allowPrivateAddresses;
    return false;
  };
};
