export type PreviewGesture =
  | { readonly state: 'none' }
  | { readonly state: 'holding' }
  | { readonly state: 'active'; readonly until: number };

/** pointer-up also covers pointercancel and window blur. */
export type PreviewInput =
  | 'pointer-down'
  | 'pointer-up'
  | 'wheel'
  | 'touch'
  | 'key';

export const INPUT_GRACE_MS = 300;
export const SCROLL_CONTINUE_MS = 150;

export const NO_PREVIEW_GESTURE: PreviewGesture = { state: 'none' };
const HOLDING: PreviewGesture = { state: 'holding' };

const activeUntil = (
  gesture: PreviewGesture,
  deadline: number,
): PreviewGesture => ({
  state: 'active',
  until:
    gesture.state === 'active' ? Math.max(gesture.until, deadline) : deadline,
});

export const receivePreviewInput = (
  gesture: PreviewGesture,
  input: PreviewInput,
  now: number,
): PreviewGesture => {
  switch (input) {
    case 'pointer-down':
      return HOLDING;
    case 'pointer-up':
      return gesture.state === 'holding'
        ? activeUntil(NO_PREVIEW_GESTURE, now + INPUT_GRACE_MS)
        : gesture;
    case 'wheel':
    case 'touch':
    case 'key':
      return gesture.state === 'holding'
        ? gesture
        : activeUntil(gesture, now + INPUT_GRACE_MS);
  }
};

/** True while the user is operating the preview: holding, or within the active deadline. */
export const isPreviewOperating = (
  gesture: PreviewGesture,
  now: number,
): boolean =>
  gesture.state === 'holding' ||
  (gesture.state === 'active' && now <= gesture.until);

/** Decides whether a preview scroll follows the user's own operation on the preview. */
export const receivePreviewScroll = (
  gesture: PreviewGesture,
  now: number,
): { readonly byUser: boolean; readonly next: PreviewGesture } => {
  if (!isPreviewOperating(gesture, now)) {
    return { byUser: false, next: NO_PREVIEW_GESTURE };
  }
  return {
    byUser: true,
    next:
      gesture.state === 'active'
        ? activeUntil(gesture, now + SCROLL_CONTINUE_MS)
        : gesture,
  };
};
