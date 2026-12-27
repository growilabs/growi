import { BlockList, isIP } from 'node:net';

/**
 * Cloud instance metadata endpoints (SSRF targets). Checked on the parsed
 * address, so every spelling the URL parser accepts — IPv4-mapped IPv6,
 * decimal / hex IPv4, expanded IPv6 — matches the same entry.
 */
const BLOCKED_METADATA_ADDRESSES = (() => {
  const list = new BlockList();
  // link-local: AWS / GCP / Azure / OpenStack metadata live here
  list.addSubnet('169.254.0.0', 16, 'ipv4');
  list.addAddress('100.100.100.200', 'ipv4'); // Alibaba Cloud
  list.addAddress('192.0.0.192', 'ipv4'); // Oracle Cloud metadata
  list.addAddress('fd00:ec2::254', 'ipv6'); // AWS IPv6
  return list;
})();

/**
 * Whether an IP address (as written in a URL or returned by DNS) is a cloud
 * metadata endpoint. Not an IP address: false.
 */
export const isCloudMetadataAddress = (address: string): boolean => {
  const family = isIP(address);
  if (family === 4) return BLOCKED_METADATA_ADDRESSES.check(address, 'ipv4');
  if (family === 6) return BLOCKED_METADATA_ADDRESSES.check(address, 'ipv6');
  return false;
};
