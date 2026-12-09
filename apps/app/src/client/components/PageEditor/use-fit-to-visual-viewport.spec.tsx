import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  ON_SCREEN_KEYBOARD_ATTR,
  useFitToVisualViewport,
  VISUAL_VIEWPORT_HEIGHT_VAR,
  VISUAL_VIEWPORT_OFFSET_TOP_VAR,
} from './use-fit-to-visual-viewport';

class FakeVisualViewport extends EventTarget {
  width = 400;
  height = 800;
  offsetTop = 0;
  scale = 1;

  change(
    geometry: Partial<
      Pick<FakeVisualViewport, 'width' | 'height' | 'offsetTop' | 'scale'>
    >,
  ): void {
    Object.assign(this, geometry);
    this.dispatchEvent(new Event('resize'));
  }
}

const readVar = (name: string): string =>
  document.documentElement.style.getPropertyValue(name);

describe('useFitToVisualViewport', () => {
  let viewport: FakeVisualViewport;

  beforeEach(() => {
    viewport = new FakeVisualViewport();
    vi.stubGlobal('visualViewport', viewport);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    document.documentElement.removeAttribute('style');
    document.documentElement.removeAttribute(ON_SCREEN_KEYBOARD_ATTR);
  });

  it('exposes the visual viewport geometry while enabled', () => {
    renderHook(() => useFitToVisualViewport(true));

    expect(readVar(VISUAL_VIEWPORT_HEIGHT_VAR)).toBe('800px');
    expect(readVar(VISUAL_VIEWPORT_OFFSET_TOP_VAR)).toBe('0px');
  });

  it('follows the viewport when the on-screen keyboard opens', () => {
    renderHook(() => useFitToVisualViewport(true));

    viewport.change({ height: 420, offsetTop: 30 });

    expect(readVar(VISUAL_VIEWPORT_HEIGHT_VAR)).toBe('420px');
    expect(readVar(VISUAL_VIEWPORT_OFFSET_TOP_VAR)).toBe('30px');
  });

  it('marks <html> only while the keyboard is open', () => {
    const root = document.documentElement;
    const { unmount } = renderHook(() => useFitToVisualViewport(true));
    expect(root.hasAttribute(ON_SCREEN_KEYBOARD_ATTR)).toBe(false);

    viewport.change({ height: 420 });
    expect(root.hasAttribute(ON_SCREEN_KEYBOARD_ATTR)).toBe(true);

    viewport.change({ height: 800 });
    expect(root.hasAttribute(ON_SCREEN_KEYBOARD_ATTR)).toBe(false);

    viewport.change({ height: 420 });
    unmount();
    expect(root.hasAttribute(ON_SCREEN_KEYBOARD_ATTR)).toBe(false);
  });

  it('marks <html> again after zooming back with the keyboard still open', () => {
    const root = document.documentElement;
    renderHook(() => useFitToVisualViewport(true));
    viewport.change({ height: 420 });

    viewport.change({ height: 300, scale: 2 });
    expect(root.hasAttribute(ON_SCREEN_KEYBOARD_ATTR)).toBe(false);

    viewport.change({ height: 420, scale: 1 });
    expect(root.hasAttribute(ON_SCREEN_KEYBOARD_ATTR)).toBe(true);
  });

  it('calls onShrink when the keyboard opens', () => {
    const onShrink = vi.fn();
    renderHook(() => useFitToVisualViewport(true, onShrink));

    viewport.change({ height: 420 });

    expect(onShrink).toHaveBeenCalledTimes(1);
  });

  it('calls onShrink at the end of a keyboard opening over several resizes', () => {
    const onShrink = vi.fn();
    renderHook(() => useFitToVisualViewport(true, onShrink));

    viewport.change({ height: 700 });
    viewport.change({ height: 600 });
    viewport.change({ height: 500 });
    onShrink.mockClear();
    viewport.change({ height: 400 });

    expect(onShrink).toHaveBeenCalledTimes(1);
  });

  it('does not call onShrink when the keyboard closes or a small bar appears', () => {
    const onShrink = vi.fn();
    renderHook(() => useFitToVisualViewport(true, onShrink));

    viewport.change({ height: 760 });
    viewport.change({ height: 800 });

    expect(onShrink).not.toHaveBeenCalled();
  });

  it('calls onShrink when the screen rotates', () => {
    const onShrink = vi.fn();
    renderHook(() => useFitToVisualViewport(true, onShrink));

    viewport.change({ width: 800, height: 400 });

    expect(onShrink).toHaveBeenCalledTimes(1);
  });

  it('judges the keyboard against the new orientation after a rotation', () => {
    const onShrink = vi.fn();
    renderHook(() => useFitToVisualViewport(true, onShrink));
    viewport.change({ width: 800, height: 400 });
    onShrink.mockClear();

    viewport.change({ height: 360 });
    expect(onShrink).not.toHaveBeenCalled();

    viewport.change({ height: 200 });
    expect(onShrink).toHaveBeenCalledTimes(1);
  });

  it('falls back to the CSS default while pinch-zoomed', () => {
    renderHook(() => useFitToVisualViewport(true));

    viewport.change({ height: 400, scale: 2 });

    expect(readVar(VISUAL_VIEWPORT_HEIGHT_VAR)).toBe('');
    expect(readVar(VISUAL_VIEWPORT_OFFSET_TOP_VAR)).toBe('');
  });

  it('sets nothing while disabled', () => {
    renderHook(() => useFitToVisualViewport(false));

    viewport.change({ height: 420 });

    expect(readVar(VISUAL_VIEWPORT_HEIGHT_VAR)).toBe('');
  });

  it('clears the variables when disabled again', () => {
    const { rerender } = renderHook(
      ({ enabled }) => useFitToVisualViewport(enabled),
      { initialProps: { enabled: true } },
    );

    rerender({ enabled: false });

    expect(readVar(VISUAL_VIEWPORT_HEIGHT_VAR)).toBe('');
    expect(readVar(VISUAL_VIEWPORT_OFFSET_TOP_VAR)).toBe('');
  });
});
