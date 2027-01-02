import { isTopPage } from '@growi/core/dist/utils/page-path-utils';

import { formatProposalShortId } from '~/features/change-proposal/client/shared';
import type {
  BasedOn,
  BasedOnRelation,
  OperationView,
} from '~/features/change-proposal/interfaces';

import {
  MAX_PROPOSAL_BASE_KEYS,
  MENTION_ASCII_SENTENCE_PUNCTUATION,
  MENTION_CLOSING_DELIMITERS,
  MENTION_OPENING_DELIMITERS,
} from '../../interfaces';

// Both keys are listed in i18next.config.ts extract.preservePatterns.
const REQUEST_TEXT_KEYS = {
  'follow-up': 'change_proposal_chat.request.follow_up',
  rework: 'change_proposal_chat.request.rework',
} as const satisfies Record<BasedOnRelation, string>;

export type BasedOnRequest = {
  readonly text: string;
  readonly proposalBase: BasedOn;
};

export type TranslateBasedOnRequest = (
  key: (typeof REQUEST_TEXT_KEYS)[BasedOnRelation],
  options: {
    readonly shortId: string;
    readonly paths: string;
    readonly interpolation: { readonly escapeValue: false };
  },
) => string;

const isMentionDelimiter = (char: string): boolean =>
  /\s/u.test(char) ||
  MENTION_OPENING_DELIMITERS.has(char) ||
  MENTION_CLOSING_DELIMITERS.has(char);

// ASCII sentence punctuation delimits only before whitespace, so it matters only at the end.
const holdsMentionDelimiter = (path: string): boolean =>
  Array.from(path).some(isMentionDelimiter) ||
  MENTION_ASCII_SENTENCE_PUNCTUATION.has(path.at(-1) ?? '');

// A bare `/` never specifies the top page, its id link does (requirements.md 4.9).
// A path holding a boundary character could also name another page through part of
// it, so it is named by its id link too. Create targets and move destinations have
// no id and keep their path as is.
const pageMention = (page: { readonly id: string; readonly path: string }) =>
  isTopPage(page.path) || holdsMentionDelimiter(page.path)
    ? `/${page.id}`
    : page.path;

// Names what the server's classifyWriteTargets checks for each type: the page, and
// for a move also its destination.
const mentionsOf = (operation: OperationView): readonly string[] => {
  const target =
    operation.page == null
      ? (operation.path ?? operation.fromPath)
      : pageMention(operation.page);
  const destination = operation.type === 'move' ? operation.toPath : undefined;
  return [target, destination].filter((path) => path != null);
};

/**
 * Builds a follow-up or rework request from the original operations the requester
 * chose. Callers pass at least one operation; beyond MAX_PROPOSAL_BASE_KEYS only the
 * first ones in order are used.
 */
export const buildBasedOnRequest = ({
  proposalId,
  relation,
  operations,
  translate,
}: {
  readonly proposalId: string;
  readonly relation: BasedOnRelation;
  readonly operations: readonly OperationView[];
  readonly translate: TranslateBasedOnRequest;
}): BasedOnRequest => {
  const originals = operations.slice(0, MAX_PROPOSAL_BASE_KEYS);
  const mentions = [...new Set(originals.flatMap(mentionsOf))];
  // Whitespace on both sides delimits every path whatever the translation puts
  // around the placeholder (design.md's delimiter rules for isSpecifiedPage).
  const text = translate(REQUEST_TEXT_KEYS[relation], {
    shortId: formatProposalShortId(proposalId),
    paths: ` ${mentions.join(' ')} `,
    interpolation: { escapeValue: false },
  }).trim();
  return {
    text,
    proposalBase: {
      proposalId,
      relation,
      operationKeys: originals.map((operation) => operation.key),
    },
  };
};
