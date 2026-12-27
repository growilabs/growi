import type { Extension } from '@codemirror/state';
import { EditorView, tooltips } from '@codemirror/view';

/**
 * Lets the autocompletion popup float outside a small editor. Without an
 * explicit `parent` the popup is appended inside `.cm-editor`, which has
 * `overflow: hidden` in CodeMirror's base theme, so it would be clipped.
 * 1080 is Bootstrap's $zindex-tooltip, so the popup paints above a popover
 * or modal the editor sits in.
 *
 * Reads `document.body`, so create it on the client only.
 */
export const createFloatingAutocompleteSettings = (): Extension => [
  tooltips({ parent: document.body }),
  EditorView.theme({
    '.cm-tooltip.cm-tooltip-autocomplete': { zIndex: '1080' },
  }),
];
