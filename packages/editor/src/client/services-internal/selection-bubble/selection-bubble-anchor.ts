export interface AnchorRect {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

// CodeMirror (LTR) places the tooltip's left edge at `left`, so moving only
// `left` to (head centre - bubbleWidth / 2) centres the bubble on the head.
// `right` stays at the head's edge because CM's out-of-view hide check compares
// `pos.right` against the visible left edge; shifting it would falsely hide the
// bubble for a head near column 0.
export const computeAnchorRect = (
  headRect: AnchorRect,
  bubbleWidth: number,
): AnchorRect => {
  const headCentre = (headRect.left + headRect.right) / 2;

  return {
    left: headCentre - bubbleWidth / 2,
    right: headRect.right,
    top: headRect.top,
    bottom: headRect.bottom,
  };
};
