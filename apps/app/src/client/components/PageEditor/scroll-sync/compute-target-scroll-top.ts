import { anchorPosition, scrollTopForAnchor } from './scroll-anchor';
import { mapPosition } from './sync-map';
import type { ScrollSide, ScrollSyncSnapshot } from './types';

/** The scrollTop for the pane opposite to `source` that keeps both reference lines on the same content. */
export const computeTargetScrollTop = (
  snapshot: ScrollSyncSnapshot,
  source: ScrollSide,
): number => {
  const target: ScrollSide = source === 'editor' ? 'preview' : 'editor';
  const sourceAnchor = anchorPosition(snapshot[source]);
  const targetAnchor = mapPosition(snapshot, sourceAnchor, source);
  return scrollTopForAnchor(targetAnchor, snapshot[target]);
};
