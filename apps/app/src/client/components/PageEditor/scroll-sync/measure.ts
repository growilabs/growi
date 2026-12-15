import type { EditorView } from '@growi/editor';

import type { LineMarker, ScrollMetrics, ScrollSyncSnapshot } from './types';

const measureEditor = (
  view: EditorView,
): Pick<
  ScrollSyncSnapshot,
  'editor' | 'editorLineCount' | 'editorTopOfLine'
> => {
  const scroller = view.scrollDOM;
  const doc = view.state.doc;
  const offset =
    view.documentTop -
    scroller.getBoundingClientRect().top +
    scroller.scrollTop;

  return {
    editor: {
      scrollTop: scroller.scrollTop,
      viewportHeight: scroller.clientHeight,
      contentEnd: offset + view.lineBlockAt(doc.length).bottom,
      scrollHeight: scroller.scrollHeight,
    },
    editorLineCount: doc.lines,
    editorTopOfLine: (line) =>
      offset + view.lineBlockAt(doc.line(line).from).top,
  };
};

/** The preview's body element; the marker cache reads the same one. */
export const previewBodyOf = (root: HTMLElement): Element | null =>
  root.firstElementChild;

const measurePreview = (root: HTMLElement): ScrollMetrics | null => {
  if (root.clientHeight === 0) {
    return null;
  }

  const body = previewBodyOf(root);
  if (body == null) {
    return null;
  }

  const rootRect = root.getBoundingClientRect();
  const bodyRect = body.getBoundingClientRect();
  const paddingBottom = Number.parseFloat(getComputedStyle(body).paddingBottom);

  return {
    scrollTop: root.scrollTop,
    viewportHeight: root.clientHeight,
    contentEnd:
      bodyRect.bottom -
      rootRect.top +
      root.scrollTop -
      (Number.isFinite(paddingBottom) ? paddingBottom : 0),
    scrollHeight: root.scrollHeight,
  };
};

export const measureSnapshot = (
  view: EditorView,
  previewRoot: HTMLElement,
  markers: readonly LineMarker[],
): ScrollSyncSnapshot | null => {
  const preview = measurePreview(previewRoot);
  if (preview == null) {
    return null;
  }

  return { ...measureEditor(view), preview, markers };
};
