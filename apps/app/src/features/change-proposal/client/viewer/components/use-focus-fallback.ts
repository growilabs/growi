import {
  type FocusEvent,
  type FocusEventHandler,
  type RefObject,
  useEffect,
  useRef,
} from 'react';

type FocusFallback<T extends HTMLElement> = {
  // Put on an element that stays, with tabIndex={-1}.
  readonly fallbackRef: RefObject<T>;
  // Put on the element around the controls that can disappear.
  readonly focusProps: {
    readonly onFocus: FocusEventHandler;
    readonly onBlur: FocusEventHandler;
  };
};

/**
 * Moves the keyboard focus to an element that stays when the control that held
 * it disappears, as a button does once its action has succeeded. Otherwise the
 * browser starts again from the top of the page.
 * A control must not become `disabled` while it holds the focus: browsers blur
 * it, which looks the same as the viewer leaving it. See BusyButton.
 */
export const useFocusFallback = <T extends HTMLElement>(): FocusFallback<T> => {
  const fallbackRef = useRef<T>(null);
  // Stays true when the focused control is removed: React raises no blur for that.
  const holdsFocusRef = useRef(false);

  // No dependencies: any render can remove the control.
  useEffect(() => {
    if (holdsFocusRef.current && document.activeElement === document.body) {
      fallbackRef.current?.focus({ preventScroll: true });
    }
  });

  return {
    fallbackRef,
    focusProps: {
      onFocus: () => {
        holdsFocusRef.current = true;
      },
      onBlur: (event: FocusEvent) => {
        // The window losing the focus also blurs, but the element keeps its place.
        holdsFocusRef.current = document.activeElement === event.target;
      },
    },
  };
};
