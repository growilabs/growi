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

const NONE: PreviewGesture = { state: 'none' };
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
        ? activeUntil(NONE, now + INPUT_GRACE_MS)
        : gesture;
    case 'wheel':
    case 'touch':
    case 'key':
      return gesture.state === 'holding'
        ? gesture
        : activeUntil(gesture, now + INPUT_GRACE_MS);
  }
};

/** Decides whether a preview scroll follows the user's own operation on the preview. */
export const receivePreviewScroll = (
  gesture: PreviewGesture,
  now: number,
): { readonly byUser: boolean; readonly next: PreviewGesture } => {
  if (gesture.state === 'holding') {
    return { byUser: true, next: gesture };
  }
  if (gesture.state === 'active' && now <= gesture.until) {
    return {
      byUser: true,
      next: activeUntil(gesture, now + SCROLL_CONTINUE_MS),
    };
  }
  return { byUser: false, next: NONE };
};

/** True while the user is operating the preview: holding, or within the active deadline. */
export const isPreviewOperating = (
  gesture: PreviewGesture,
  now: number,
): boolean =>
  gesture.state === 'holding' ||
  (gesture.state === 'active' && now <= gesture.until);
