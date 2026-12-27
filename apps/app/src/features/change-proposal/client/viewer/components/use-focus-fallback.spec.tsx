// @vitest-environment happy-dom

import { act, render, screen } from '@testing-library/react';

import { useFocusFallback } from './use-focus-fallback';

const Subject = ({ hasControl }: { hasControl: boolean }) => {
  const { fallbackRef, focusProps } = useFocusFallback<HTMLHeadingElement>();
  return (
    <div {...focusProps}>
      <h2 ref={fallbackRef} tabIndex={-1}>
        heading
      </h2>
      {hasControl && <button type="button">control</button>}
    </div>
  );
};

const heading = () => screen.getByRole('heading');
const button = () => screen.getByRole('button');

describe('useFocusFallback', () => {
  it('moves the focus when the focused control goes away', () => {
    const { rerender } = render(<Subject hasControl />);
    act(() => button().focus());

    rerender(<Subject hasControl={false} />);

    expect(document.activeElement).toBe(heading());
  });

  it('leaves the focus alone when the viewer had left the control', () => {
    const { rerender } = render(<Subject hasControl />);
    act(() => button().focus());
    act(() => button().blur());

    rerender(<Subject hasControl={false} />);

    expect(document.activeElement).toBe(document.body);
  });

  it('leaves the focus alone when the control was never focused', () => {
    const { rerender } = render(<Subject hasControl />);

    rerender(<Subject hasControl={false} />);

    expect(document.activeElement).toBe(document.body);
  });
});
