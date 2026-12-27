import {
  type EditorState,
  StateEffect,
  type StateEffectType,
  StateField,
  type Transaction,
} from '@codemirror/state';
import type { EditorView, Rect, Tooltip, TooltipView } from '@codemirror/view';

import { computeAnchorRect } from './selection-bubble-anchor.js';

// Same as the "Comment" bubble's Popper offset.
export const BUBBLE_GAP_PX = 8;

export const dismissBubbleEffect: StateEffectType<null> =
  StateEffect.define<null>();
export const bubbleFocusEffect: StateEffectType<boolean> =
  StateEffect.define<boolean>();

export interface BubbleState {
  readonly dismissed: boolean;
  readonly focused: boolean;
  readonly tooltip: Tooltip | null;
}

// CM's tooltip measure hides any rect lying wholly above / left of the
// visible area, which is how its default `coordsAtPos` path treats `null`.
const OUTSIDE_RECT: Rect = {
  left: Number.NEGATIVE_INFINITY,
  right: Number.NEGATIVE_INFINITY,
  top: Number.NEGATIVE_INFINITY,
  bottom: Number.NEGATIVE_INFINITY,
};

const createTooltipViewFactory =
  (createDom: (view: EditorView) => HTMLElement) =>
  (view: EditorView): TooltipView => {
    const dom = createDom(view);
    return {
      dom,
      offset: { x: 0, y: BUBBLE_GAP_PX },
      // The TooltipView is reused while shown, so read the selection direction
      // at measure time rather than capturing it.
      getCoords: (pos: number): Rect => {
        const { head, from } = view.state.selection.main;
        const headRect = view.coordsAtPos(pos, head === from ? 1 : -1);
        if (headRect == null) {
          return OUTSIDE_RECT;
        }
        return computeAnchorRect(headRect, dom.getBoundingClientRect().width);
      },
    };
  };

const nextDismissed = (dismissed: boolean, tr: Transaction): boolean => {
  if (tr.effects.some((e) => e.is(dismissBubbleEffect))) {
    return true;
  }
  return tr.selection != null ? false : dismissed;
};

const nextFocused = (focused: boolean, tr: Transaction): boolean =>
  tr.effects.reduce(
    (acc, e) => (e.is(bubbleFocusEffect) ? e.value : acc),
    focused,
  );

export const createSelectionBubbleField = (
  createDom: (view: EditorView) => HTMLElement,
): StateField<BubbleState> => {
  // CM reuses the TooltipView (and its DOM) only when `create` is the same
  // function, so it is built once per field (see design.md
  // selection-bubble-tooltip).
  const create = createTooltipViewFactory(createDom);

  const toTooltip = (
    state: EditorState,
    dismissed: boolean,
    focused: boolean,
  ): Tooltip | null => {
    const { main } = state.selection;
    if (state.readOnly || main.empty || dismissed || !focused) {
      return null;
    }
    return { pos: main.head, above: true, create };
  };

  return StateField.define<BubbleState>({
    create: () => ({ dismissed: false, focused: false, tooltip: null }),
    update: (value, tr) => {
      const dismissed = nextDismissed(value.dismissed, tr);
      const focused = nextFocused(value.focused, tr);
      return {
        dismissed,
        focused,
        tooltip: toTooltip(tr.state, dismissed, focused),
      };
    },
  });
};
