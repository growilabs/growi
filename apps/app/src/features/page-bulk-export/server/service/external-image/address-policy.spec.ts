import {
  type AddressClass,
  classifyAddress,
  createAddressPolicy,
} from './address-policy';

type Row = readonly [address: string, expected: AddressClass];

const ipv4Rows: readonly Row[] = [
  // public, including the addresses just outside each non-public range
  ['8.8.8.8', 'public'],
  ['1.1.1.1', 'public'],
  ['9.255.255.255', 'public'],
  ['11.0.0.0', 'public'],
  ['100.63.255.255', 'public'],
  ['100.128.0.0', 'public'],
  ['126.255.255.255', 'public'],
  ['128.0.0.0', 'public'],
  ['169.253.255.255', 'public'],
  ['169.255.0.0', 'public'],
  ['172.15.255.255', 'public'],
  ['172.32.0.0', 'public'],
  ['192.167.255.255', 'public'],
  ['192.169.0.0', 'public'],
  ['198.17.255.255', 'public'],
  ['198.20.0.0', 'public'],
  ['223.255.255.255', 'public'],

  // private
  ['10.0.0.0', 'private'],
  ['10.255.255.255', 'private'],
  ['172.16.0.0', 'private'],
  ['172.31.255.255', 'private'],
  ['192.168.0.0', 'private'],
  ['192.168.255.255', 'private'],
  ['100.64.0.0', 'private'], // shared address space (CGNAT)
  ['100.127.255.255', 'private'],

  // forbidden
  ['0.0.0.0', 'forbidden'], // unspecified
  ['0.255.255.255', 'forbidden'], // "this network"
  ['127.0.0.1', 'forbidden'], // loopback
  ['127.255.255.255', 'forbidden'],
  ['169.254.0.0', 'forbidden'], // link-local
  ['169.254.169.254', 'forbidden'], // AWS / GCP / Azure metadata
  ['100.100.100.200', 'forbidden'], // Alibaba Cloud metadata, inside 100.64/10
  ['192.0.0.192', 'forbidden'], // Oracle Cloud metadata
  ['192.0.0.8', 'forbidden'], // IETF protocol assignments
  ['192.0.2.1', 'forbidden'], // TEST-NET-1
  ['198.51.100.1', 'forbidden'], // TEST-NET-2
  ['203.0.113.1', 'forbidden'], // TEST-NET-3
  ['192.88.99.1', 'forbidden'], // deprecated 6to4 relay anycast
  ['198.18.0.0', 'forbidden'], // benchmarking
  ['198.19.255.255', 'forbidden'],
  ['224.0.0.1', 'forbidden'], // multicast
  ['233.252.0.1', 'forbidden'], // MCAST-TEST-NET
  ['239.255.255.250', 'forbidden'],
  ['240.0.0.1', 'forbidden'], // reserved
  ['255.255.255.254', 'forbidden'],
  ['255.255.255.255', 'forbidden'], // limited broadcast
];

const ipv6Rows: readonly Row[] = [
  // public
  ['2606:4700:4700::1111', 'public'],
  ['2001:4860:4860::8888', 'public'],
  ['2a00:1450:4001:82a::200e', 'public'],
  ['2001:200::1', 'public'], // first address after the IETF 2001::/23 block
  ['2001:db7:ffff:ffff:ffff:ffff:ffff:ffff', 'public'],
  ['2001:db9::1', 'public'],
  ['2003::1', 'public'],
  ['3ffe::1', 'public'],
  ['3fff:1000::1', 'public'], // just after 3fff::/20

  // private (ULA); not caught by the "outside 2000::/3" rule
  ['fc00::1', 'private'],
  ['fd12:3456:789a::1', 'private'],
  ['fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff', 'private'],

  // forbidden
  ['::', 'forbidden'], // unspecified
  ['::1', 'forbidden'], // loopback
  ['0:0:0:0:0:0:0:1', 'forbidden'],
  ['::127.0.0.1', 'forbidden'], // IPv4-compatible
  ['::8.8.8.8', 'forbidden'],
  ['::ffff:0:808:808', 'forbidden'], // IPv4-translated
  ['64:ff9b::7f00:1', 'forbidden'], // NAT64 well-known prefix
  ['64:ff9b::808:808', 'forbidden'],
  ['64:ff9b::8.8.8.8', 'forbidden'],
  ['64:ff9b:1::808:808', 'forbidden'], // NAT64 local-use prefix
  ['100::1', 'forbidden'], // discard-only
  ['2001::1', 'forbidden'], // Teredo
  ['2001:0:4136:e378:8000:63bf:3fff:fdd2', 'forbidden'],
  ['2001:2::1', 'forbidden'], // benchmarking
  ['2001:10::1', 'forbidden'], // ORCHID
  ['2001:20::1', 'forbidden'], // ORCHIDv2
  ['2001:1ff:ffff:ffff:ffff:ffff:ffff:ffff', 'forbidden'], // end of 2001::/23
  ['2001:db8::1', 'forbidden'], // documentation
  ['3fff::1', 'forbidden'], // documentation (RFC 9637)
  ['2002::1', 'forbidden'], // 6to4
  ['2002:7f00:1::1', 'forbidden'],
  ['2002:808:808::1', 'forbidden'],
  ['fe80::1', 'forbidden'], // link-local
  ['fe80::1%eth0', 'forbidden'],
  ['fec0::1', 'forbidden'], // deprecated site-local
  ['ff02::1', 'forbidden'], // multicast
  ['fd00:ec2::254', 'forbidden'], // AWS metadata, inside fc00::/7
  ['4000::1', 'forbidden'], // outside 2000::/3
  ['8000::1', 'forbidden'],
  ['e000::1', 'forbidden'],
  ['1fff:ffff:ffff:ffff:ffff:ffff:ffff:ffff', 'forbidden'],
];

const nonIpRows: readonly Row[] = [
  ['', 'forbidden'],
  ['example.com', 'forbidden'],
  ['localhost', 'forbidden'],
  ['[::1]', 'forbidden'],
  ['[2606:4700:4700::1111]', 'forbidden'],
  // URL parsing turns these into dotted IPv4; unparsed they are not IPs
  ['2130706433', 'forbidden'],
  ['0x7f.1', 'forbidden'],
  ['127.1', 'forbidden'],
  ['010.0.0.1', 'forbidden'],
  [' 8.8.8.8', 'forbidden'],
  ['8.8.8.0/24', 'forbidden'],
];

const toMappedHex = (ipv4: string): string => {
  const [a, b, c, d] = ipv4.split('.').map(Number);
  const high = ((a << 8) | b).toString(16);
  const low = ((c << 8) | d).toString(16);
  return `::ffff:${high}:${low}`;
};

// Every IPv4 row, written as IPv4-mapped IPv6 in both dotted and hex form,
// and in the fully expanded hex form.
const ipv4MappedRows: readonly Row[] = ipv4Rows.flatMap(
  ([address, expected]): Row[] => [
    [`::ffff:${address}`, expected],
    [toMappedHex(address), expected],
    [
      `0:0:0:0:0:ffff:${toMappedHex(address).slice('::ffff:'.length)}`,
      expected,
    ],
  ],
);

const allRows: readonly Row[] = [
  ...ipv4Rows,
  ...ipv6Rows,
  ...ipv4MappedRows,
  ...nonIpRows,
];

describe('classifyAddress', () => {
  describe('IPv4', () => {
    it.each(ipv4Rows)('%s is %s', (address, expected) => {
      expect(classifyAddress(address)).toBe(expected);
    });
  });

  describe('IPv6', () => {
    it.each(ipv6Rows)('%s is %s', (address, expected) => {
      expect(classifyAddress(address)).toBe(expected);
    });
  });

  describe('IPv4-mapped IPv6 is classified by the IPv4 rules', () => {
    it.each(ipv4MappedRows)('%s is %s', (address, expected) => {
      expect(classifyAddress(address)).toBe(expected);
    });
  });

  describe('a string that is not an IP address', () => {
    it.each(nonIpRows)('%j is %s', (address, expected) => {
      expect(classifyAddress(address)).toBe(expected);
    });
  });
});

describe('createAddressPolicy', () => {
  describe('without allowPrivateAddresses, only public addresses are allowed', () => {
    const isAllowed = createAddressPolicy({ allowPrivateAddresses: false });

    it.each(allRows)('%j (%s)', (address, expected) => {
      expect(isAllowed(address)).toBe(expected === 'public');
    });
  });

  describe('with allowPrivateAddresses, private addresses are also allowed', () => {
    const isAllowed = createAddressPolicy({ allowPrivateAddresses: true });

    it.each(allRows)('%j (%s)', (address, expected) => {
      expect(isAllowed(address)).toBe(expected !== 'forbidden');
    });
  });

  describe('with allowPrivateAddresses, loopback and cloud metadata stay rejected', () => {
    const isAllowed = createAddressPolicy({ allowPrivateAddresses: true });

    it.each([
      'fd00:ec2::254',
      '100.100.100.200',
      '::ffff:100.100.100.200',
      '::ffff:6464:64c8',
      '169.254.169.254',
      '192.0.0.192',
      '127.0.0.1',
      '::ffff:127.0.0.1',
      '::ffff:7f00:1',
      '::1',
    ])('%s', (address) => {
      expect(isAllowed(address)).toBe(false);
    });
  });
});
