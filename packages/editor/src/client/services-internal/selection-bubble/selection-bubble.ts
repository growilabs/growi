import type { Extension, StateField } from '@codemirror/state';
import {
  type Command,
  EditorView,
  keymap,
  showTooltip,
  ViewPlugin,
} from '@codemirror/view';
import type { TFunction } from 'i18next';

import { createBubbleDom } from './selection-bubble-dom.js';
import { BUBBLE_OPERATIONS } from './selection-bubble-operations.js';
import {
  type BubbleState,
  bubbleFocusEffect,
  createSelectionBubbleField,
  dismissBubbleEffect,
} from './selection-bubble-tooltip.js';

const createDismissCommand =
  (field: StateField<BubbleState>): Command =>
  (view) => {
    if (view.state.field(field).tooltip == null) {
      return false;
    }
    view.dispatch({ effects: dismissBubbleEffect.of(null) });
    return true;
  };

// A plugin is constructed inside a view update, where dispatching is not
// allowed, so the initial focus is reported from a microtask (see design.md
// selection-bubble（factory）).
const focusInitializer = ViewPlugin.define((view) => {
  let destroyed = false;
  queueMicrotask(() => {
    if (destroyed) {
      return;
    }
    view.dispatch({ effects: bubbleFocusEffect.of(view.hasFocus) });
  });
  return {
    destroy: () => {
      destroyed = true;
    },
  };
});

export const selectionBubble = (t: TFunction): Extension => {
  const field = createSelectionBubbleField((view) =>
    createBubbleDom(view, t, BUBBLE_OPERATIONS),
  );

  return [
    field,
    showTooltip.compute([field], (state) => state.field(field).tooltip),
    keymap.of([{ key: 'Escape', run: createDismissCommand(field) }]),
    EditorView.focusChangeEffect.of((_, focusing) =>
      bubbleFocusEffect.of(focusing),
    ),
    focusInitializer,
  ];
};
