import {
  EditorSelection,
  EditorState,
  type Extension,
  type StateField,
  type TransactionSpec,
} from '@codemirror/state';
import { EditorView, type Rect, type TooltipView } from '@codemirror/view';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  BUBBLE_GAP_PX,
  type BubbleState,
  bubbleFocusEffect,
  createSelectionBubbleField,
  dismissBubbleEffect,
} from './selection-bubble-tooltip.js';

const BUBBLE_WIDTH = 100;

const createBubbleDomStub = (): HTMLElement => {
  const dom = document.createElement('div');
  vi.spyOn(dom, 'getBoundingClientRect').mockReturnValue(
    DOMRect.fromRect({ x: 0, y: 0, width: BUBBLE_WIDTH, height: 30 }),
  );
  return dom;
};

const setup = (
  doc: string,
  anchor: number,
  head: number,
  extraExtensions: Extension[] = [],
): { field: StateField<BubbleState>; state: EditorState } => {
  const field = createSelectionBubbleField(createBubbleDomStub);
  const state = EditorState.create({
    doc,
    selection: EditorSelection.single(anchor, head),
    extensions: [field, ...extraExtensions],
  });
  return { field, state };
};

const focus = (state: EditorState): EditorState =>
  state.update({ effects: bubbleFocusEffect.of(true) }).state;

const apply = (state: EditorState, spec: TransactionSpec): EditorState =>
  state.update(spec).state;

// A remote (y-codemirror.next) edit carries changes but no selection.
const remoteInsertAtStart = (state: EditorState): EditorState =>
  apply(state, { changes: { from: 0, insert: 'x' } });

describe('createSelectionBubbleField', () => {
  describe('visibility', () => {
    it('shows a tooltip for a non-empty selection while focused', () => {
      const { field, state } = setup('hello world', 0, 5);

      expect(focus(state).field(field).tooltip).not.toBeNull();
    });

    it('hides the tooltip when the selection becomes empty', () => {
      const { field, state } = setup('hello world', 0, 5);

      const collapsed = apply(focus(state), { selection: { anchor: 3 } });

      expect(collapsed.field(field).tooltip).toBeNull();
    });

    it('starts unfocused, so a non-empty selection alone shows nothing', () => {
      const { field, state } = setup('hello world', 0, 5);

      expect(state.field(field).focused).toBe(false);
      expect(state.field(field).tooltip).toBeNull();
    });

    it('never shows on a read-only editor', () => {
      const { field, state } = setup('hello world', 0, 5, [
        EditorState.readOnly.of(true),
      ]);

      expect(focus(state).field(field).tooltip).toBeNull();
    });

    it('hides on focus loss and shows again on focus regain', () => {
      const { field, state } = setup('hello world', 0, 5);
      const blurred = apply(focus(state), {
        effects: bubbleFocusEffect.of(false),
      });

      expect(blurred.field(field).tooltip).toBeNull();
      expect(focus(blurred).field(field).tooltip).not.toBeNull();
    });
  });

  describe('dismiss', () => {
    it('hides on dismiss and shows again after a selection transaction', () => {
      const { field, state } = setup('hello world', 0, 5);
      const dismissed = apply(focus(state), {
        effects: dismissBubbleEffect.of(null),
      });

      expect(dismissed.field(field).tooltip).toBeNull();

      const reselected = apply(dismissed, {
        selection: { anchor: 0, head: 8 },
      });

      expect(reselected.field(field).tooltip).not.toBeNull();
    });

    it('stays dismissed across a remote edit that specifies no selection', () => {
      const { field, state } = setup('hello world', 0, 5);
      const dismissed = apply(focus(state), {
        effects: dismissBubbleEffect.of(null),
      });

      const afterRemote = remoteInsertAtStart(dismissed);

      expect(afterRemote.selection.main.empty).toBe(false);
      expect(afterRemote.field(field).tooltip).toBeNull();
    });

    it('lets an explicit dismiss win over a selection in the same transaction', () => {
      const { field, state } = setup('hello world', 0, 5);

      const next = apply(focus(state), {
        selection: { anchor: 0, head: 8 },
        effects: dismissBubbleEffect.of(null),
      });

      expect(next.field(field).tooltip).toBeNull();
    });
  });

  describe('tooltip spec', () => {
    it('anchors at the selection end for a forward selection', () => {
      const { field, state } = setup('hello world', 2, 7);

      expect(focus(state).field(field).tooltip?.pos).toBe(7);
    });

    it('anchors at the selection start for a backward selection', () => {
      const { field, state } = setup('hello world', 7, 2);

      expect(focus(state).field(field).tooltip?.pos).toBe(2);
    });

    it('prefers showing above the selection', () => {
      const { field, state } = setup('hello world', 0, 5);

      expect(focus(state).field(field).tooltip?.above).toBe(true);
    });

    it('keeps the same create function while shown across a remote edit', () => {
      const { field, state } = setup('hello world', 0, 5);
      const shown = focus(state);

      const afterRemote = remoteInsertAtStart(shown);

      expect(afterRemote.field(field).tooltip).not.toBeNull();
      expect(afterRemote.field(field).tooltip?.create).toBe(
        shown.field(field).tooltip?.create,
      );
    });
  });

  describe('tooltip view', () => {
    const views: EditorView[] = [];

    afterEach(() => {
      views.splice(0).forEach((view) => {
        view.destroy();
      });
    });

    const createShownView = (
      anchor: number,
      head: number,
    ): { view: EditorView; tooltipView: TooltipView } => {
      const { field, state } = setup('hello world', anchor, head);
      const view = new EditorView({ state: focus(state) });
      views.push(view);
      const tooltip = view.state.field(field).tooltip;
      if (tooltip == null) throw new Error('expected a tooltip');
      return { view, tooltipView: tooltip.create(view) };
    };

    // Distinct rects per side make the chosen side observable in the result.
    const rectForSide = (side: number): Rect =>
      side > 0
        ? { left: 200, right: 210, top: 50, bottom: 70 }
        : { left: 100, right: 110, top: 50, bottom: 70 };

    it(`keeps a ${BUBBLE_GAP_PX}px gap from the selection`, () => {
      const { tooltipView } = createShownView(0, 5);

      expect(BUBBLE_GAP_PX).toBe(8);
      expect(tooltipView.offset).toEqual({ x: 0, y: 8 });
    });

    it('centres on the character before the head for a forward selection', () => {
      const { view, tooltipView } = createShownView(2, 7);
      vi.spyOn(view, 'coordsAtPos').mockImplementation((_pos, side = 1) =>
        rectForSide(side),
      );

      const coords = tooltipView.getCoords?.(7);

      // head rect (side -1) centre 105 minus half the bubble width
      expect(coords).toEqual({ left: 55, right: 110, top: 50, bottom: 70 });
    });

    it('centres on the character after the head for a backward selection', () => {
      const { view, tooltipView } = createShownView(7, 2);
      vi.spyOn(view, 'coordsAtPos').mockImplementation((_pos, side = 1) =>
        rectForSide(side),
      );

      const coords = tooltipView.getCoords?.(2);

      // head rect (side 1) centre 205 minus half the bubble width
      expect(coords).toEqual({ left: 155, right: 210, top: 50, bottom: 70 });
    });

    it('reads the selection direction at measure time while the view is reused', () => {
      const { view, tooltipView } = createShownView(2, 7);
      vi.spyOn(view, 'coordsAtPos').mockImplementation((_pos, side = 1) =>
        rectForSide(side),
      );

      view.dispatch({ selection: { anchor: 7, head: 2 } });
      const coords = tooltipView.getCoords?.(2);

      expect(coords).toEqual({ left: 155, right: 210, top: 50, bottom: 70 });
    });

    it('returns a rect CodeMirror treats as outside the editor when the head has no coordinates', () => {
      const { view, tooltipView } = createShownView(0, 5);
      vi.spyOn(view, 'coordsAtPos').mockReturnValue(null);

      const coords = tooltipView.getCoords?.(5);
      if (coords == null) throw new Error('expected getCoords');

      // CM hides a tooltip whose rect lies wholly above / left of any visible area
      expect(coords.bottom).toBe(Number.NEGATIVE_INFINITY);
      expect(coords.right).toBe(Number.NEGATIVE_INFINITY);
    });
  });
});
