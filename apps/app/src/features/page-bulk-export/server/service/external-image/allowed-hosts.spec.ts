import {
  type AllowedHostEntry,
  isHostAllowed,
  parseAllowedHostEntry,
} from './allowed-hosts';

const parse = (raw: string): AllowedHostEntry => {
  const result = parseAllowedHostEntry(raw);
  if (!result.ok) {
    throw new Error(`expected ${JSON.stringify(raw)} to be accepted`);
  }
  return result.entry;
};

// Callers pass URL#hostname, so build the hostname the same way.
const hostnameOf = (url: string): string => new URL(url).hostname;

const allowed = (url: string, rawEntries: readonly string[]): boolean =>
  isHostAllowed(hostnameOf(url), rawEntries.map(parse));

const storedText = (entry: AllowedHostEntry): string => {
  switch (entry.kind) {
    case 'host':
      return entry.host;
    case 'wildcard':
      return entry.pattern;
    case 'ip':
      return entry.address;
  }
};

describe('parseAllowedHostEntry', () => {
  describe('accepts the three kinds of entries', () => {
    it.each<[string, AllowedHostEntry]>([
      ['example.com', { kind: 'host', host: 'example.com' }],
      ['images.example.co.jp', { kind: 'host', host: 'images.example.co.jp' }],
      ['localhost', { kind: 'host', host: 'localhost' }],
      ['cdn-1.example.com', { kind: 'host', host: 'cdn-1.example.com' }],
      ['*.example.com', { kind: 'wildcard', pattern: '*.example.com' }],
      ['*.cdn.example.com', { kind: 'wildcard', pattern: '*.cdn.example.com' }],
      ['192.0.2.1', { kind: 'ip', address: '192.0.2.1' }],
      ['2001:db8::1', { kind: 'ip', address: '2001:db8::1' }],
      ['::1', { kind: 'ip', address: '::1' }],
    ])('%j', (raw, expected) => {
      expect(parseAllowedHostEntry(raw)).toEqual({ ok: true, entry: expected });
    });
  });

  describe('normalizes the entry', () => {
    it.each<[string, AllowedHostEntry]>([
      ['  example.com  ', { kind: 'host', host: 'example.com' }],
      ['Images.EXAMPLE.com', { kind: 'host', host: 'images.example.com' }],
      ['example.com.', { kind: 'host', host: 'example.com' }],
      ['*.EXAMPLE.com', { kind: 'wildcard', pattern: '*.example.com' }],
      ['日本語.jp', { kind: 'host', host: 'xn--wgv71a119e.jp' }],
      [
        '画像.日本語.jp',
        { kind: 'host', host: 'xn--o1qu10g.xn--wgv71a119e.jp' },
      ],
      ['*.日本語.jp', { kind: 'wildcard', pattern: '*.xn--wgv71a119e.jp' }],
      ['2001:DB8:0000::0001', { kind: 'ip', address: '2001:db8::1' }],
      ['0:0:0:0:0:0:0:1', { kind: 'ip', address: '::1' }],
      ['::ffff:127.0.0.1', { kind: 'ip', address: '::ffff:7f00:1' }],
    ])('%j', (raw, expected) => {
      expect(parseAllowedHostEntry(raw)).toEqual({ ok: true, entry: expected });
    });
  });

  it.each([
    'Example.COM',
    '*.日本語.jp',
    '2001:DB8:0000::0001',
    '::ffff:127.0.0.1',
    '192.0.2.1',
  ])('re-parsing the stored text of %j yields the same entry', (raw) => {
    const entry = parse(raw);
    expect(parseAllowedHostEntry(storedText(entry))).toEqual({
      ok: true,
      entry,
    });
  });

  describe('rejects', () => {
    it.each([
      // empty
      '',
      '   ',
      // scheme, port, path, query, fragment, userinfo
      'https://example.com',
      '//example.com',
      'example.com:8080',
      'example.com/images',
      'example.com/',
      'example.com?a=1',
      'example.com#top',
      'user@example.com',
      'example.com\\images',
      'ex%41mple.com',
      // the same delimiters written in full-width forms
      'example.com／images',
      'example.com：8080',
      // wildcard anywhere other than a leading "*."
      '*',
      '*.',
      '*example.com',
      'f*.example.com',
      'a.*.example.com',
      'example.*',
      '*.*.example.com',
      '**.example.com',
      'xn--*.example.com',
      '＊.example.com',
      // "*." followed by fewer than two labels
      '*.com',
      '*.jp',
      // not a valid hostname
      'exa mple.com',
      'a..example.com',
      '.example.com',
      '-a.example.com',
      'a-.example.com',
      'a_b.example.com',
      `${'a'.repeat(64)}.example.com`,
      `${'a.'.repeat(127)}com`,
      'foo.123',
      // IP addresses written in a non-canonical notation
      '127.1',
      '0x7f.0.0.1',
      '192.000.002.001',
      '1.2.3',
      '*.0.2.1',
      // IPv6 with brackets, a zone ID, a port or a prefix length
      '[2001:db8::1]',
      '[::1]:8080',
      'fe80::1%eth0',
      '2001:db8::/32',
      '192.0.2.0/24',
    ])('%j', (raw) => {
      expect(parseAllowedHostEntry(raw)).toEqual({ ok: false });
    });
  });
});

describe('isHostAllowed', () => {
  it('matches nothing when the list is empty', () => {
    expect(isHostAllowed(hostnameOf('https://example.com/a.png'), [])).toBe(
      false,
    );
    expect(isHostAllowed(hostnameOf('http://192.0.2.1/a.png'), [])).toBe(false);
  });

  describe('host entries (8.1)', () => {
    it('matches the same host regardless of letter case', () => {
      expect(allowed('https://example.com/a.png', ['example.com'])).toBe(true);
      expect(allowed('https://EXAMPLE.com/a.png', ['example.com'])).toBe(true);
      expect(allowed('https://example.com/a.png', ['Example.COM'])).toBe(true);
    });

    it('does not restrict by scheme or port', () => {
      expect(allowed('http://example.com:8080/a.png', ['example.com'])).toBe(
        true,
      );
    });

    it('matches the host written with a trailing dot', () => {
      expect(allowed('https://example.com./a.png', ['example.com'])).toBe(true);
    });

    it('does not match other hosts, subdomains or parent domains', () => {
      expect(allowed('https://example.org/a.png', ['example.com'])).toBe(false);
      expect(allowed('https://a.example.com/a.png', ['example.com'])).toBe(
        false,
      );
      expect(allowed('https://example.com/a.png', ['a.example.com'])).toBe(
        false,
      );
      expect(allowed('https://notexample.com/a.png', ['example.com'])).toBe(
        false,
      );
    });

    it('matches when any entry in the list matches', () => {
      expect(
        allowed('https://b.example.org/a.png', [
          'example.com',
          '*.example.org',
          '192.0.2.1',
        ]),
      ).toBe(true);
    });
  });

  describe('wildcard entries (8.2, 8.3, 8.4: RFC 6125)', () => {
    it('matches exactly one label in place of "*"', () => {
      expect(allowed('https://a.example.com/a.png', ['*.example.com'])).toBe(
        true,
      );
      expect(allowed('https://A.Example.COM/a.png', ['*.example.com'])).toBe(
        true,
      );
    });

    it('does not match the domain itself', () => {
      expect(allowed('https://example.com/a.png', ['*.example.com'])).toBe(
        false,
      );
    });

    it('does not match deeper subdomains', () => {
      expect(allowed('https://a.b.example.com/a.png', ['*.example.com'])).toBe(
        false,
      );
      expect(
        allowed('https://a.b.example.com/a.png', ['*.b.example.com']),
      ).toBe(true);
    });

    it('does not match a host that only ends with the same text', () => {
      expect(allowed('https://a.notexample.com/a.png', ['*.example.com'])).toBe(
        false,
      );
    });
  });

  describe('internationalized domain names (8.5)', () => {
    it('matches a host entry written in Unicode or in ASCII against either form of URL', () => {
      for (const entry of ['日本語.jp', 'xn--wgv71a119e.jp']) {
        expect(allowed('https://日本語.jp/a.png', [entry])).toBe(true);
        expect(allowed('https://xn--wgv71a119e.jp/a.png', [entry])).toBe(true);
      }
    });

    it('matches a wildcard under an internationalized domain', () => {
      expect(allowed('https://a.日本語.jp/a.png', ['*.日本語.jp'])).toBe(true);
      expect(allowed('https://a.b.日本語.jp/a.png', ['*.日本語.jp'])).toBe(
        false,
      );
      expect(allowed('https://日本語.jp/a.png', ['*.日本語.jp'])).toBe(false);
    });

    // Node only refuses to expand "*" inside an "xn--" label of the pattern
    // (e.g. "xn--*"), which the parser already rejects. A leading "*." label
    // does match an internationalized label of the host.
    it('lets a leading "*." match an internationalized label', () => {
      expect(allowed('https://画像.example.com/a.png', ['*.example.com'])).toBe(
        true,
      );
      expect(
        allowed('https://xn--o1qu10g.example.com/a.png', ['*.example.com']),
      ).toBe(true);
    });
  });

  describe('IP address entries', () => {
    it('matches the same IPv4 address', () => {
      expect(allowed('http://192.0.2.1/a.png', ['192.0.2.1'])).toBe(true);
      expect(allowed('http://192.0.2.2/a.png', ['192.0.2.1'])).toBe(false);
    });

    it('matches an IPv4 address written in a notation the URL parser normalizes', () => {
      expect(allowed('http://0xc0.0.2.1/a.png', ['192.0.2.1'])).toBe(true);
      expect(allowed('http://3221225985/a.png', ['192.0.2.1'])).toBe(true);
    });

    it('matches an IPv6 address regardless of notation (URL hostnames come with brackets)', () => {
      expect(allowed('http://[::1]/a.png', ['0:0:0:0:0:0:0:1'])).toBe(true);
      expect(allowed('http://[0:0:0:0:0:0:0:1]/a.png', ['::1'])).toBe(true);
      expect(
        allowed('http://[2001:DB8:0:0::1]/a.png', ['2001:0db8:0000::0001']),
      ).toBe(true);
      expect(allowed('http://[2001:db8::2]/a.png', ['2001:db8::1'])).toBe(
        false,
      );
    });

    it('treats an IPv4-mapped IPv6 address as a different entry from the IPv4 address', () => {
      expect(allowed('http://[::ffff:192.0.2.1]/a.png', ['192.0.2.1'])).toBe(
        false,
      );
      expect(allowed('http://192.0.2.1/a.png', ['::ffff:192.0.2.1'])).toBe(
        false,
      );
      expect(
        allowed('http://[::ffff:c000:201]/a.png', ['::ffff:192.0.2.1']),
      ).toBe(true);
    });

    it('does not match an IP address against host or wildcard entries, nor a host against IP entries', () => {
      expect(allowed('http://192.0.2.1/a.png', ['*.0.2.1.example'])).toBe(
        false,
      );
      expect(allowed('http://192.0.2.1/a.png', ['example.com'])).toBe(false);
      expect(allowed('https://example.com/a.png', ['192.0.2.1'])).toBe(false);
    });
  });
});
