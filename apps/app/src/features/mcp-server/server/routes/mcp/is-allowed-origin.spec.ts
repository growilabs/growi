import { isAllowedOrigin } from './is-allowed-origin';

describe('isAllowedOrigin', () => {
  const siteUrl = 'https://wiki.example.com';

  it('allows a request without an Origin header', () => {
    expect(isAllowedOrigin(undefined, siteUrl)).toBe(true);
  });

  it('allows the same origin as the site URL', () => {
    expect(isAllowedOrigin('https://wiki.example.com', siteUrl)).toBe(true);
  });

  it.each([
    'https://wiki.example.com/',
    'https://wiki.example.com/growi',
    'https://wiki.example.com/growi/',
  ])('compares against the origin of a site URL such as %s', (url) => {
    expect(isAllowedOrigin('https://wiki.example.com', url)).toBe(true);
  });

  it('treats the default port as equal to no port', () => {
    expect(isAllowedOrigin('https://wiki.example.com:443', siteUrl)).toBe(true);
  });

  it('allows a non-default port only when the site URL has it too', () => {
    expect(
      isAllowedOrigin('http://localhost:3000', 'http://localhost:3000'),
    ).toBe(true);
  });

  it.each([
    ['a different host', 'https://evil.example.com'],
    ['a subdomain', 'https://sub.wiki.example.com'],
    ['a different scheme', 'http://wiki.example.com'],
    ['a different port', 'https://wiki.example.com:8443'],
    ['the null origin', 'null'],
    ['a malformed value', 'not a url'],
    ['an empty value', ''],
  ])('rejects %s', (_label, origin) => {
    expect(isAllowedOrigin(origin, siteUrl)).toBe(false);
  });

  it('rejects a present Origin when the site URL is malformed, without throwing', () => {
    expect(isAllowedOrigin('https://wiki.example.com', 'not a url')).toBe(
      false,
    );
  });
});
