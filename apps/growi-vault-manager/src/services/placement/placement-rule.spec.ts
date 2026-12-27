import { PageGrant } from '@growi/core';
import { describe, expect, it } from 'vitest';

import { resolvePlacement } from './placement-rule.js';
import type { PageRecord } from './types.js';

const buildPage = (overrides: Partial<PageRecord> = {}): PageRecord => ({
  _id: 'p1',
  path: '/some/page',
  grant: PageGrant.GRANT_PUBLIC,
  grantedUserIds: [],
  grantedGroupIds: [],
  revisionId: 'r1',
  isEmpty: false,
  ...overrides,
});

const namespacesOf = (page: PageRecord): string[] => {
  const result = resolvePlacement(page);
  return result.kind === 'placed' ? result.targets.map((t) => t.namespace) : [];
};

describe('resolvePlacement: namespaces derived from grant', () => {
  it('places a public page in public with its mapped file path and revision', () => {
    expect(resolvePlacement(buildPage())).toEqual({
      kind: 'placed',
      revisionId: 'r1',
      targets: [{ namespace: 'public', filePath: 'some/page.md' }],
    });
  });

  it('places a restricted page in restricted-link', () => {
    expect(
      namespacesOf(buildPage({ grant: PageGrant.GRANT_RESTRICTED })),
    ).toEqual(['restricted-link']);
  });

  it('places a group page once per granted group', () => {
    expect(
      namespacesOf(
        buildPage({
          grant: PageGrant.GRANT_USER_GROUP,
          grantedGroupIds: ['g1', 'g2'],
        }),
      ),
    ).toEqual(['group-g1', 'group-g2']);
  });

  it('has no duplicate targets when a group is granted twice', () => {
    const result = resolvePlacement(
      buildPage({
        grant: PageGrant.GRANT_USER_GROUP,
        grantedGroupIds: ['g1', 'g1'],
      }),
    );
    expect(result.kind === 'placed' && result.targets).toHaveLength(1);
  });

  it('places an only-me page by granted user, not by creator', () => {
    expect(
      namespacesOf(
        buildPage({ grant: PageGrant.GRANT_OWNER, grantedUserIds: ['u1'] }),
      ),
    ).toEqual(['user-u1-only-me']);
  });

  it('has no placement for a group page with no granted group', () => {
    expect(
      resolvePlacement(buildPage({ grant: PageGrant.GRANT_USER_GROUP })),
    ).toEqual({ kind: 'none' });
  });

  it('has no placement for an only-me page with no granted user', () => {
    expect(
      resolvePlacement(buildPage({ grant: PageGrant.GRANT_OWNER })),
    ).toEqual({ kind: 'none' });
  });
});

describe('resolvePlacement: no placement', () => {
  it('when the page is not in the DB', () => {
    expect(resolvePlacement(null)).toEqual({ kind: 'none' });
  });

  it('when the page is in the trash', () => {
    expect(resolvePlacement(buildPage({ path: '/trash/foo' }))).toEqual({
      kind: 'none',
    });
    expect(resolvePlacement(buildPage({ path: '/trash' }))).toEqual({
      kind: 'none',
    });
  });

  it('when the page is empty', () => {
    expect(resolvePlacement(buildPage({ isEmpty: true }))).toEqual({
      kind: 'none',
    });
  });

  it('when the page has no revision', () => {
    expect(resolvePlacement(buildPage({ revisionId: null }))).toEqual({
      kind: 'none',
    });
  });

  it('when the grant is unknown', () => {
    expect(resolvePlacement(buildPage({ grant: 99 }))).toEqual({
      kind: 'none',
    });
    expect(
      resolvePlacement(buildPage({ grant: PageGrant.GRANT_SPECIFIED })),
    ).toEqual({ kind: 'none' });
  });

  it('when the grant is missing (a pages document without the field)', () => {
    const page = buildPage({ grant: undefined });
    expect(resolvePlacement(page)).toEqual({ kind: 'none' });
  });
});
