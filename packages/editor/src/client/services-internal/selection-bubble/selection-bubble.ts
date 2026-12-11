import type { Extension, StateField } from '@codemirror/state';
import {
  type Command,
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

// Reconciles `focused` with the real focus instead of relying on
// focusChangeEffect (see research.md's focus-sync Decision). Construction and
// update run inside a view update, where dispatching is not allowed, hence the
// microtask.
const createFocusSync = (field: StateField<BubbleState>): Extension =>
  ViewPlugin.define(
    (view) => {
      let destroyed = false;
      let scheduled = false;

      const isOutOfSync = (): boolean =>
        view.state.field(field).focused !== view.hasFocus;

      const schedule = (): void => {
        if (scheduled || !isOutOfSync()) {
          return;
        }
        scheduled = true;
        queueMicrotask(() => {
          scheduled = false;
          if (destroyed || !isOutOfSync()) {
            return;
          }
          view.dispatch({ effects: bubbleFocusEffect.of(view.hasFocus) });
        });
      };

      schedule();

      return {
        schedule,
        update: schedule,
        destroy: () => {
          destroyed = true;
        },
      };
    },
    {
      eventObservers: {
        focus() {
          this.schedule();
        },
        blur() {
          this.schedule();
        },
      },
    },
  );

export const selectionBubble = (t: TFunction): Extension => {
  const field = createSelectionBubbleField((view) =>
    createBubbleDom(view, t, BUBBLE_OPERATIONS),
  );

  return [
    field,
    showTooltip.compute([field], (state) => state.field(field).tooltip),
    keymap.of([{ key: 'Escape', run: createDismissCommand(field) }]),
    createFocusSync(field),
  ];
};
