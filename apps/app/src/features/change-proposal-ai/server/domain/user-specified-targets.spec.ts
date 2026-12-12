import {
  isSpecifiedPage,
  isSpecifiedPlacement,
  TOP_PAGE_PHRASES,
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

describe('isSpecifiedPage for the top page', () => {
  const topPage = page('/');

  it.each([
    ['a bare slash between spaces', 'please fix / and tell me'],
    ['a bare slash in brackets', '「/」を直して'],
    ['a bare slash as the whole message', '/'],
    ['a mention of the top page', 'fix @/ please'],
  ])('does not match %s', (_, text) => {
    expect(isSpecifiedPage(topPage, [text])).toBe(false);
  });

  it.each(
    Object.entries(TOP_PAGE_PHRASES).flatMap(([locale, phrases]) =>
      phrases.map((phrase) => [locale, phrase]),
    ),
  )('matches the %s phrase "%s" delimited by spaces', (_, phrase) => {
    expect(isSpecifiedPage(topPage, [`fix the ${phrase} please`])).toBe(true);
  });

  it.each([
    ['ja_JP', 'トップページを直して'],
    ['ja_JP', '「ルートページ」を直して'],
    ['en_US', 'Fix the Top Page, please'],
    ['en_US', 'update the ROOT PAGE.'],
    ['fr_FR', 'Modifie la Page Racine.'],
    ['zh_CN', '修改「根页面」'],
    ['ko_KR', '루트 페이지 수정해 주세요'],
  ])('matches a %s phrase in a natural sentence: %s', (_, text) => {
    expect(isSpecifiedPage(topPage, [text])).toBe(true);
  });

  it.each([
    ['a Latin phrase inside a longer word', 'fix the desktop page please'],
    ['a Latin phrase followed by more letters', 'fix the top pages please'],
    ['a katakana phrase preceded by katakana', 'デスクトップページを直して'],
    ['a katakana phrase followed by katakana', 'トップページャーを直して'],
    ['a katakana phrase followed by a kanji', 'トップページ用の画像'],
    ['a Han phrase followed by a Han character', '修改根页面们'],
    ['a Hangul phrase followed by a particle', '루트 페이지를 수정해'],
    ['a word for upper-level pages in general', '顶级页面 /team'],
  ])('does not match %s', (_, text) => {
    expect(isSpecifiedPage(topPage, [text])).toBe(false);
  });

  it('matches the page-ID link of the top page', () => {
    expect(isSpecifiedPage(topPage, [`fix /${pageId} please`])).toBe(true);
  });

  it('does not treat a top-page phrase as specifying another page', () => {
    expect(isSpecifiedPage(page('/a'), ['トップページを直して'])).toBe(false);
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

  it('does not count the top page as a parent even when named by a phrase', () => {
    expect(isSpecifiedPlacement('/x', ['トップページの下に作って'])).toBe(
      false,
    );
    expect(isSpecifiedPlacement('/x', ['put it under the top page'])).toBe(
      false,
    );
  });

  it('does not match the top page itself from a bare slash', () => {
    expect(isSpecifiedPlacement('/', ['move it to / please'])).toBe(false);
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
