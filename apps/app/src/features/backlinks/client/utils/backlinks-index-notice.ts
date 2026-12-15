import type { IBacklinksIndexState } from '../../interfaces/backlink';

export type BacklinksIndexNotice =
  | { readonly kind: 'partial'; readonly coveredSince: string }
  | { readonly kind: 'building' }
  | null;

/**
 * Which gap the panel flags: any coverage short of `all`; an unread summary flags nothing.
 * Skipped pages, and a run over them, are not flagged (design.md, the panel's `indexState`).
 */
export const toBacklinksIndexNotice = (
  indexState: IBacklinksIndexState | null,
): BacklinksIndexNotice => {
  if (indexState == null || indexState.coverage === 'all') return null;
  if (indexState.coverage === 'partial' && indexState.coveredSince != null) {
    return { kind: 'partial', coveredSince: indexState.coveredSince };
  }
  return { kind: 'building' };
};
