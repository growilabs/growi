import {
  isSpecifiedPage,
  isSpecifiedPlacement,
} from './user-specified-targets';

const pageId = '0123456789abcdef01234567';
const page = (path: string) => ({ id: pageId, path });

describe('isSpecifiedPage', () => {
  it.each([
    ['a mention inserted between spaces', 'please fix /a and tell me'],
    ['a mention at the start and end of a line', '/a'],
    ['a mention after @', 'fix @/a please'],
    ['a path in Japanese brackets', '「/a」を直して'],
    ['a path followed by a Japanese full stop', '対象は /a。'],
    ['a path followed by a Japanese comma', '/a、/b を直して'],
    ['a path followed by ASCII punctuation', 'fix (/a), then stop.'],
    ['a path followed by a full-width space', '/a　を直して'],
    ['a path with a trailing slash', 'fix /a/ please'],
    ['a path followed by a period at the end of the text', 'fix /a.'],
    ['a path followed by an ASCII comma and a space', 'fix /a, then /b'],
    ['a path followed by an ASCII colon and a space', 'target /a: fix it'],
  ])('matches %s', (_, text) => {
    expect(isSpecifiedPage(page('/a'), [text])).toBe(true);
  });

  it.each([
    ['a path directly followed by a particle', '/aを直して'],
    ['a longer path that starts with the same characters', 'fix /ab please'],
    ['a child path of the page', 'fix /a/b please'],
    ['a path preceded by a letter', 'see x/a please'],
    ['a file-name-like path', 'see /a.md please'],
    ['a path followed by an ASCII comma and a letter', 'see /a,b please'],
  ])('does not match %s', (_, text) => {
    expect(isSpecifiedPage(page('/a'), [text])).toBe(false);
  });

  it('does not match a version-like path that continues past a period', () => {
    expect(isSpecifiedPage(page('/docs/v1'), ['see /docs/v1.2 please'])).toBe(
      false,
    );
  });

  it('treats a page path with a trailing slash the same as without', () => {
    expect(isSpecifiedPage(page('/a/'), ['fix /a please'])).toBe(true);
  });

  it('matches a page-ID link delimited by spaces or punctuation', () => {
    expect(isSpecifiedPage(page('/a'), [`fix /${pageId} please`])).toBe(true);
    expect(isSpecifiedPage(page('/a'), [`「/${pageId}」`])).toBe(true);
  });

  it('does not match a page-ID link followed by more characters', () => {
    expect(isSpecifiedPage(page('/a'), [`fix /${pageId}x please`])).toBe(false);
  });

  it('looks for the path in each message separately', () => {
    expect(isSpecifiedPage(page('/ab'), ['fix /a', 'b please'])).toBe(false);
    expect(isSpecifiedPage(page('/a'), ['hello', 'fix /a'])).toBe(true);
  });

  it('finds a later delimited occurrence after an undelimited one', () => {
    expect(isSpecifiedPage(page('/a'), ['/aを直して。 /a も'])).toBe(true);
  });

  it('returns false when no user text is given', () => {
    expect(isSpecifiedPage(page('/a'), [])).toBe(false);
  });
});

describe('isSpecifiedPlacement', () => {
  it('matches the path itself', () => {
    expect(isSpecifiedPlacement('/a/new', ['create /a/new please'])).toBe(true);
  });

  it('matches a path under a specified page', () => {
    expect(isSpecifiedPlacement('/a/b/c', ['put it under /a/b'])).toBe(true);
    expect(isSpecifiedPlacement('/a/b/c', ['put it under /a/'])).toBe(true);
  });

  it('does not count the top page as a parent', () => {
    expect(isSpecifiedPlacement('/x', ['put it under / please'])).toBe(false);
  });

  it('does not match a sibling whose path shares a prefix', () => {
    expect(isSpecifiedPlacement('/ab/c', ['put it under /a'])).toBe(false);
  });

  it('does not match a path followed by a particle', () => {
    expect(isSpecifiedPlacement('/a/new', ['/aの下に作って'])).toBe(false);
  });

  it('does not match a path under a page specified only by its page-ID link', () => {
    expect(isSpecifiedPlacement('/a/new', [`under /${pageId}`])).toBe(false);
  });
});
