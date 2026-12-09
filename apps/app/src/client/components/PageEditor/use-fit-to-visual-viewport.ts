import { useEffect, useRef } from 'react';

export const VISUAL_VIEWPORT_HEIGHT_VAR = '--grw-visual-viewport-height';
export const VISUAL_VIEWPORT_OFFSET_TOP_VAR =
  '--grw-visual-viewport-offset-top';

// Smaller shrinks (an address bar or an IME suggestion bar appearing) are not
// treated as the keyboard opening.
const KEYBOARD_MIN_HEIGHT = 150;

type VisualViewportGeometry = Pick<
  VisualViewport,
  'height' | 'offsetTop' | 'scale'
>;

export type VisualViewportVars = {
  readonly height: number;
  readonly offsetTop: number;
};

/**
 * Returns the geometry the editing layout should fit into,
 * or null when the layout should fall back to its CSS default.
 */
export const toVisualViewportVars = (
  viewport: VisualViewportGeometry,
): VisualViewportVars | null => {
  // Pinch-zoom shrinks the visual viewport too; shrinking the layout with it
  // would fight the user's zoom, so only follow the on-screen keyboard at 1x.
  if (Math.abs(viewport.scale - 1) > 0.01) {
    return null;
  }
  return { height: viewport.height, offsetTop: viewport.offsetTop };
};

const clearVars = (style: CSSStyleDeclaration): void => {
  style.removeProperty(VISUAL_VIEWPORT_HEIGHT_VAR);
  style.removeProperty(VISUAL_VIEWPORT_OFFSET_TOP_VAR);
};

/**
 * While enabled, exposes the visual viewport (the area not covered by the
 * on-screen keyboard) as CSS variables on <html>, so the editing layout can
 * keep its bottom toolbars above the keyboard.
 *
 * @param onShrink called on each shrink while the visual viewport is short enough to mean the keyboard is open
 */
export const useFitToVisualViewport = (
  enabled: boolean,
  onShrink?: () => void,
): void => {
  const onShrinkRef = useRef(onShrink);
  onShrinkRef.current = onShrink;

  useEffect(() => {
    const viewport = window.visualViewport;
    if (!enabled || viewport == null) {
      return;
    }

    const { style } = document.documentElement;
    // The keyboard may open over several resize events, so judge each shrink
    // against the tallest height seen rather than against the previous event.
    let tallestHeight: number | undefined;
    let previousHeight: number | undefined;
    let previousWidth: number | undefined;

    const update = () => {
      const vars = toVisualViewportVars(viewport);
      if (vars == null) {
        clearVars(style);
        tallestHeight = undefined;
        previousHeight = undefined;
        return;
      }

      // The editing layout never scrolls the window, but iOS scrolls it to
      // reveal the focused caret; undo that so the layout stays anchored.
      if (window.scrollY !== 0) {
        window.scrollTo(0, 0);
      }

      style.setProperty(VISUAL_VIEWPORT_HEIGHT_VAR, `${vars.height}px`);
      style.setProperty(VISUAL_VIEWPORT_OFFSET_TOP_VAR, `${vars.offsetTop}px`);

      // A rotation changes the width; heights from the other orientation say
      // nothing about the keyboard. The caret may have left the view, though.
      if (viewport.width !== previousWidth) {
        if (previousWidth != null) {
          onShrinkRef.current?.();
        }
        tallestHeight = undefined;
        previousHeight = undefined;
        previousWidth = viewport.width;
      }

      const isShrinking =
        previousHeight != null && vars.height < previousHeight;
      const isKeyboardOpen =
        tallestHeight != null &&
        tallestHeight - vars.height >= KEYBOARD_MIN_HEIGHT;
      if (isShrinking && isKeyboardOpen) {
        onShrinkRef.current?.();
      }
      previousHeight = vars.height;
      tallestHeight = Math.max(tallestHeight ?? 0, vars.height);
    };

    update();
    viewport.addEventListener('resize', update);
    viewport.addEventListener('scroll', update);

    return () => {
      viewport.removeEventListener('resize', update);
      viewport.removeEventListener('scroll', update);
      clearVars(style);
    };
  }, [enabled]);
};
