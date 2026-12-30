import {
  Compartment,
  type Extension,
  StateEffect,
  Transaction,
  type TransactionSpec,
} from '@codemirror/state';
import { type EditorView, ViewPlugin } from '@codemirror/view';
import type * as Y from 'yjs';

/*
 * The link between the editor and the shared text decides who may put what
 * where. There is only one at a time:
 *
 * - shown:  shared text -> editor. This is the only way into the editor, which
 *           refuses every other change meanwhile
 * - shared: both ways
 *
 * The editor holds the same text as the shared one in either case. So changing
 * the link does not touch the text, and the caret, the selection and an ongoing
 * composition stay where they are.
 */
const link = new Compartment();

const setLink = (
  view: EditorView,
  extension: Extension,
  spec?: TransactionSpec,
): void => {
  view.dispatch({
    ...spec,
    effects:
      link.get(view.state) == null
        ? StateEffect.appendConfig.of(link.of(extension))
        : link.reconfigure(extension),
    annotations: Transaction.addToHistory.of(false),
    // also while input from the user is refused
    filter: false,
  });
};

const followExtension = (yText: Y.Text): Extension =>
  ViewPlugin.define((view) => {
    const observer = (event: Y.YTextEvent) => {
      // The positions of all changes refer to the text before the event
      const changes: { from: number; to?: number; insert?: string }[] = [];
      let pos = 0;
      for (const { retain, delete: deleted, insert } of event.delta) {
        if (typeof insert === 'string') {
          changes.push({ from: pos, insert });
        } else if (deleted != null) {
          changes.push({ from: pos, to: pos + deleted });
          pos += deleted;
        } else {
          pos += retain ?? 0;
        }
      }
      view.dispatch({
        changes,
        annotations: Transaction.addToHistory.of(false),
        filter: false,
      });
    };
    yText.observe(observer);
    return { destroy: () => yText.unobserve(observer) };
  });

/** Replace the whole text of the editor by the shared one, and keep it up to date */
export const openYText = (view: EditorView, yText: Y.Text): void => {
  setLink(view, followExtension(yText), {
    changes: { from: 0, to: view.state.doc.length, insert: yText.toString() },
  });
};

/** Go on with only showing the text which has been opened */
export const showYText = (view: EditorView, yText: Y.Text): void => {
  setLink(view, followExtension(yText));
};

/** Go on with sharing the text which has been opened, by the given extension */
export const shareYText = (view: EditorView, extension: Extension): void => {
  setLink(view, extension);
};

/** Empty the editor, without touching the shared text */
export const closeYText = (view: EditorView): void => {
  setLink(view, [], { changes: { from: 0, to: view.state.doc.length } });
};
