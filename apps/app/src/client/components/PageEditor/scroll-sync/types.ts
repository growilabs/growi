/** Positions are in the pane's scroll coordinates (0 = top of scrollable content). */
export interface ScrollMetrics {
  readonly scrollTop: number;
  readonly viewportHeight: number;
  /** Scroll coordinate of the content's bottom edge, excluding any scroll-past-end padding. */
  readonly contentEnd: number;
  /** Full scrollable height, including any scroll-past-end padding. */
  readonly scrollHeight: number;
}

/** A preview block's Markdown start line (1-based) and its top in preview scroll coordinates. */
export interface LineMarker {
  readonly line: number;
  readonly top: number;
}

export type ScrollSide = 'editor' | 'preview';

export interface ScrollSyncSnapshot {
  readonly editor: ScrollMetrics;
  readonly preview: ScrollMetrics;
  /** Normalized: strictly increasing in both line and top (see normalizeMarkers). */
  readonly markers: readonly LineMarker[];
  readonly editorLineCount: number;
  /** Top of an editor line (1..editorLineCount) in editor scroll coordinates. Called lazily. */
  readonly editorTopOfLine: (line: number) => number;
}
