import type { SWRResponse } from 'swr';
import useSWRImmutable from 'swr/immutable';

import { apiv3Post } from '~/client/util/apiv3-client';
import type {
  PathSuggestion,
  SuggestPathResponse,
} from '~/features/ai-tools/suggest-path/interfaces/suggest-path-types';

export type PlacementTarget = {
  readonly draftId: string;
  readonly operationKey: string;
  readonly body: string;
};

// suggest-path refuses a longer body; the beginning is enough to place the page.
const SUGGEST_PATH_MAX_BODY_LENGTH = 100_000;

/**
 * Placement candidates for a created page from suggest-path. Each call runs the
 * AI, so the result is fetched once per operation and never revalidated, and the
 * key names the operation instead of carrying the body.
 */
export const usePlacementCandidates = (
  target: PlacementTarget | null,
): SWRResponse<readonly PathSuggestion[], Error> =>
  useSWRImmutable<readonly PathSuggestion[], Error>(
    target == null
      ? null
      : [
          'change-proposal-ai/placement-candidates',
          target.draftId,
          target.operationKey,
        ],
    async () => {
      if (target == null) {
        return [];
      }
      const res = await apiv3Post<SuggestPathResponse>(
        '/ai-tools/suggest-path',
        { body: target.body.slice(0, SUGGEST_PATH_MAX_BODY_LENGTH) },
      );
      return res.data.suggestions;
    },
  );
