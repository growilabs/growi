import * as fs from 'node:fs';
import * as path from 'node:path';
import i18next from 'i18next';

import type {
  BasedOnRelation,
  OperationView,
} from '~/features/change-proposal/interfaces';
import {
  isSpecifiedPage,
  isSpecifiedPlacement,
} from '~/features/change-proposal-ai/server/domain';

import { MAX_PROPOSAL_BASE_KEYS } from '../../interfaces';
import {
  buildBasedOnRequest,
  type TranslateBasedOnRequest,
} from './build-based-on-request';

const LOCALES = ['en_US', 'ja_JP', 'zh_CN', 'fr_FR', 'ko_KR'] as const;
const RELATIONS: readonly BasedOnRelation[] = ['follow-up', 'rework'];

const readTranslation = (locale: string): Record<string, unknown> =>
  JSON.parse(
    fs.readFileSync(
      path.resolve(
        import.meta.dirname,
        `../../../../../public/static/locales/${locale}/translation.json`,
      ),
      'utf-8',
    ),
  ) as Record<string, unknown>;

// A real i18next instance with its default HTML escaping, so the test also shows that
// the paths reach the text unescaped.
const translatorFor = (locale: string): TranslateBasedOnRequest => {
  const instance = i18next.createInstance();
  instance.init({
    lng: locale,
    resources: { [locale]: { translation: readTranslation(locale) } },
    initImmediate: false,
  });
  return (key, options) => instance.t(key, options);
};

const editOf = (key: string, page: { id: string; path: string }) =>
  ({
    key,
    type: 'edit',
    status: 'stale',
    page,
    path: page.path,
  }) as const satisfies OperationView;

const createOf = (key: string, createPath: string) =>
  ({
    key,
    type: 'create',
    status: 'failed',
    path: createPath,
  }) as const satisfies OperationView;

const moveOf = (
  key: string,
  page: { id: string; path: string },
  toPath: string,
) =>
  ({
    key,
    type: 'move',
    status: 'skipped',
    page,
    fromPath: page.path,
    toPath,
  }) as const satisfies OperationView;

const PROPOSAL_ID = '6650a1b2c3d4e5f6a7b8c9d0';

const topPage = { id: '6650000000000000000000aa', path: '/' };
const spacedPage = {
  id: '6650000000000000000000bb',
  path: '/team/meeting notes',
};
const movedPage = { id: '6650000000000000000000cc', path: '/drafts/plan' };
const nestedPage = { id: '6650000000000000000000dd', path: '/a/b' };

describe('buildBasedOnRequest', () => {
  describe.each(LOCALES)('with the %s text', (locale) => {
    const translate = translatorFor(locale);

    it.each(
      RELATIONS,
    )('names every target so that the server takes it as specified (%s)', (relation) => {
      const { text } = buildBasedOnRequest({
        proposalId: PROPOSAL_ID,
        relation,
        operations: [
          editOf('k1', nestedPage),
          editOf('k2', topPage),
          editOf('k3', spacedPage),
          createOf('k4', '/new/page'),
          moveOf('k5', movedPage, '/archive/plan'),
        ],
        translate,
      });
      const userText = [text];

      expect(isSpecifiedPage(nestedPage, userText)).toBe(true);
      expect(isSpecifiedPage(topPage, userText)).toBe(true);
      expect(isSpecifiedPage(spacedPage, userText)).toBe(true);
      expect(isSpecifiedPlacement('/new/page', userText)).toBe(true);
      expect(isSpecifiedPage(movedPage, userText)).toBe(true);
      expect(isSpecifiedPlacement('/archive/plan', userText)).toBe(true);
    });

    it('carries the short id of the original Change Proposal', () => {
      const { text } = buildBasedOnRequest({
        proposalId: PROPOSAL_ID,
        relation: 'follow-up',
        operations: [editOf('k1', nestedPage)],
        translate,
      });

      expect(text).toContain('#a7b8c9d0');
    });
  });

  it('names the top page by its id link, never by a bare slash', () => {
    const { text } = buildBasedOnRequest({
      proposalId: PROPOSAL_ID,
      relation: 'rework',
      operations: [editOf('k1', topPage)],
      translate: translatorFor('en_US'),
    });

    expect(text).toContain(`/${topPage.id}`);
    expect(text).not.toMatch(/\s\/(\s|$)/);
  });

  it.each([
    { path: '/x /secret/page', inner: '/secret/page' },
    { path: '/x(/secret/page', inner: '/secret/page' },
    { path: '/team/secret)memo', inner: '/team/secret' },
    { path: '/team/secret」メモ', inner: '/team/secret' },
    { path: '/team/secret.', inner: '/team/secret' },
  ])('names $path by its id link, so no part of the path names $inner', ({
    path: splitPath,
    inner,
  }) => {
    const splitPage = { id: '6650000000000000000000ee', path: splitPath };
    const innerPage = { id: '6650000000000000000000ff', path: inner };

    const { text } = buildBasedOnRequest({
      proposalId: PROPOSAL_ID,
      relation: 'follow-up',
      operations: [editOf('k1', splitPage)],
      translate: translatorFor('en_US'),
    });

    expect(isSpecifiedPage(splitPage, [text])).toBe(true);
    expect(isSpecifiedPage(innerPage, [text])).toBe(false);
  });

  it('names a page once even when several operations target it', () => {
    const { text } = buildBasedOnRequest({
      proposalId: PROPOSAL_ID,
      relation: 'follow-up',
      operations: [editOf('k1', nestedPage), editOf('k2', nestedPage)],
      translate: translatorFor('en_US'),
    });

    expect(text.split(nestedPage.path)).toHaveLength(2);
  });

  it.each(RELATIONS)('returns the original as passed for %s', (relation) => {
    const { proposalBase } = buildBasedOnRequest({
      proposalId: PROPOSAL_ID,
      relation,
      operations: [editOf('k1', nestedPage), createOf('k2', '/new')],
      translate: translatorFor('en_US'),
    });

    expect(proposalBase).toEqual({
      proposalId: PROPOSAL_ID,
      relation,
      operationKeys: ['k1', 'k2'],
    });
  });

  it('keeps the first operations up to the limit, in order, and names only those pages', () => {
    const operations = Array.from(
      { length: MAX_PROPOSAL_BASE_KEYS + 1 },
      (_, index) => createOf(`k${index}`, `/p/${index}`),
    );

    const { text, proposalBase } = buildBasedOnRequest({
      proposalId: PROPOSAL_ID,
      relation: 'follow-up',
      operations,
      translate: translatorFor('en_US'),
    });

    expect(proposalBase.operationKeys).toEqual(
      operations.slice(0, MAX_PROPOSAL_BASE_KEYS).map((op) => op.key),
    );
    expect(
      isSpecifiedPlacement(`/p/${MAX_PROPOSAL_BASE_KEYS - 1}`, [text]),
    ).toBe(true);
    expect(isSpecifiedPlacement(`/p/${MAX_PROPOSAL_BASE_KEYS}`, [text])).toBe(
      false,
    );
  });
});
