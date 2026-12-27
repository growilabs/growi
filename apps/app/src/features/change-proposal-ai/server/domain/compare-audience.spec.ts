import type { AudienceFacts } from './compare-audience';
import { isReadPageNarrower } from './compare-audience';

const REQUESTER = 'requester';

const publicPage = (pageId: string | null = 'public-page'): AudienceFacts => ({
  kind: 'public',
  pageId,
});
const linkOnly = (pageId = 'link-page'): AudienceFacts => ({
  kind: 'link-only',
  pageId,
});
const users = (
  userIds: readonly string[],
  pageId: string | null = 'users-page',
): AudienceFacts => ({ kind: 'users', pageId, userIds });
const groups = (
  groupIds: readonly string[],
  applicableGroupIds: readonly string[],
  pageId: string | null = 'groups-page',
): AudienceFacts => ({ kind: 'groups', pageId, groupIds, applicableGroupIds });
const unknown = (pageId: string | null = 'unknown-page'): AudienceFacts => ({
  kind: 'unknown',
  pageId,
});

describe('isReadPageNarrower', () => {
  it('rule 1: a target only the requester can read has no narrower read page, but a target others can read does', () => {
    const ownerOnlyTarget = users([REQUESTER], 'target');
    expect(isReadPageNarrower(linkOnly(), ownerOnlyTarget, REQUESTER)).toBe(
      false,
    );
    expect(isReadPageNarrower(unknown(), ownerOnlyTarget, REQUESTER)).toBe(
      false,
    );

    const sharedTarget = users([REQUESTER, 'other'], 'target');
    expect(isReadPageNarrower(linkOnly(), sharedTarget, REQUESTER)).toBe(true);
    const otherOwnerTarget = users(['other'], 'target');
    expect(isReadPageNarrower(linkOnly(), otherOwnerTarget, REQUESTER)).toBe(
      true,
    );
  });

  it('rule 2: reading the write target itself is not narrower, but a different page with the same audience kind is judged by the later rules', () => {
    expect(
      isReadPageNarrower(linkOnly('same'), linkOnly('same'), REQUESTER),
    ).toBe(false);
    expect(
      isReadPageNarrower(linkOnly('read'), linkOnly('target'), REQUESTER),
    ).toBe(true);
  });

  it('rule 2: two audiences without a page id (a page to be created) are not the same page', () => {
    expect(isReadPageNarrower(unknown(null), publicPage(null), REQUESTER)).toBe(
      true,
    );
  });

  it('rule 3: an unknown audience on either side is narrower, even when the read page is public', () => {
    expect(isReadPageNarrower(unknown(), publicPage('target'), REQUESTER)).toBe(
      true,
    );
    expect(isReadPageNarrower(publicPage(), unknown('target'), REQUESTER)).toBe(
      true,
    );
  });

  it('rule 4: a public read page is not narrower than any known target', () => {
    expect(
      isReadPageNarrower(publicPage(), publicPage('target'), REQUESTER),
    ).toBe(false);
    expect(
      isReadPageNarrower(
        publicPage(),
        groups(['g'], ['g'], 'target'),
        REQUESTER,
      ),
    ).toBe(false);
    expect(
      isReadPageNarrower(publicPage(), linkOnly('target'), REQUESTER),
    ).toBe(false);
  });

  it('rule 5: a link-only read page is narrower than any other target, even a public one', () => {
    expect(
      isReadPageNarrower(linkOnly(), publicPage('target'), REQUESTER),
    ).toBe(true);
    expect(
      isReadPageNarrower(linkOnly(), groups(['g'], ['g'], 'target'), REQUESTER),
    ).toBe(true);
  });

  it('rule 6: a users read page is not narrower when every target user can read it, and is narrower otherwise', () => {
    const read = users([REQUESTER, 'a', 'b']);
    expect(
      isReadPageNarrower(read, users([REQUESTER, 'a'], 'target'), REQUESTER),
    ).toBe(false);
    expect(
      isReadPageNarrower(read, users(['a', 'c'], 'target'), REQUESTER),
    ).toBe(true);
    // An empty user list cannot be confirmed to fit.
    expect(isReadPageNarrower(read, users([], 'target'), REQUESTER)).toBe(true);
  });

  it('rule 6: a users read page is narrower than a public or group target', () => {
    const read = users([REQUESTER, 'a']);
    expect(isReadPageNarrower(read, publicPage('target'), REQUESTER)).toBe(
      true,
    );
    expect(
      isReadPageNarrower(read, groups(['g'], ['g'], 'target'), REQUESTER),
    ).toBe(true);
  });

  it('rule 7: a group read page is not narrower when every target group is within its groups or their descendants, and is narrower otherwise', () => {
    const read = groups(['parent'], ['parent', 'child']);
    expect(
      isReadPageNarrower(
        read,
        groups(['child'], ['child'], 'target'),
        REQUESTER,
      ),
    ).toBe(false);
    expect(
      isReadPageNarrower(
        read,
        groups(['parent', 'child'], ['parent', 'child'], 'target'),
        REQUESTER,
      ),
    ).toBe(false);
    expect(
      isReadPageNarrower(
        read,
        groups(['child', 'other'], ['child', 'other'], 'target'),
        REQUESTER,
      ),
    ).toBe(true);
    // An empty group list cannot be confirmed to fit.
    expect(isReadPageNarrower(read, groups([], [], 'target'), REQUESTER)).toBe(
      true,
    );
  });

  it('rule 7 compares against the read page applicable groups, not the target ones', () => {
    // The target's descendants do not widen what the read page allows.
    const read = groups(['child'], ['child']);
    expect(
      isReadPageNarrower(
        read,
        groups(['parent'], ['parent', 'child'], 'target'),
        REQUESTER,
      ),
    ).toBe(true);
  });

  it('when no rule applies the read page is narrower, e.g. copying a group page into a public page', () => {
    expect(
      isReadPageNarrower(groups(['g'], ['g']), publicPage('target'), REQUESTER),
    ).toBe(true);
    expect(
      isReadPageNarrower(
        groups(['g'], ['g']),
        users(['a'], 'target'),
        REQUESTER,
      ),
    ).toBe(true);
  });
});
