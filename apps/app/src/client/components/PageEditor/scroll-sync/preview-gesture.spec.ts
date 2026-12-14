import {
  INPUT_GRACE_MS,
  isPreviewOperating,
  type PreviewGesture,
  receivePreviewInput,
  receivePreviewScroll,
  SCROLL_CONTINUE_MS,
} from './preview-gesture';

const NONE: PreviewGesture = { state: 'none' };
const HOLDING: PreviewGesture = { state: 'holding' };

describe('receivePreviewScroll', () => {
  it('is not by the user when no input preceded the scroll', () => {
    const result = receivePreviewScroll(NONE, 1000);
    expect(result.byUser).toBe(false);
    expect(result.next).toEqual(NONE);
  });

  it.each([
    'wheel',
    'touch',
    'key',
  ] as const)('is by the user within INPUT_GRACE_MS after %s', (input) => {
    const gesture = receivePreviewInput(NONE, input, 1000);
    expect(receivePreviewScroll(gesture, 1000 + INPUT_GRACE_MS).byUser).toBe(
      true,
    );
  });

  it('is not by the user after the deadline, and returns to none', () => {
    const gesture = receivePreviewInput(NONE, 'wheel', 1000);
    const result = receivePreviewScroll(gesture, 1000 + INPUT_GRACE_MS + 1);
    expect(result.byUser).toBe(false);
    expect(result.next).toEqual(NONE);
  });

  it('stays by the user past INPUT_GRACE_MS while scrolls keep coming within SCROLL_CONTINUE_MS (inertia)', () => {
    let gesture = receivePreviewInput(NONE, 'wheel', 0);
    let now = 0;
    const step = SCROLL_CONTINUE_MS - 10;
    for (let i = 0; i < 10; i++) {
      now += step;
      const result = receivePreviewScroll(gesture, now);
      expect(result.byUser).toBe(true);
      gesture = result.next;
    }
    expect(now).toBeGreaterThan(INPUT_GRACE_MS);
  });

  it('stops being by the user once a gap exceeds SCROLL_CONTINUE_MS after the input deadline', () => {
    let gesture = receivePreviewInput(NONE, 'wheel', 0);
    gesture = receivePreviewScroll(gesture, INPUT_GRACE_MS).next;
    const result = receivePreviewScroll(
      gesture,
      INPUT_GRACE_MS + SCROLL_CONTINUE_MS + 1,
    );
    expect(result.byUser).toBe(false);
  });

  it('is by the user for any length of time between pointer-down and pointer-up', () => {
    const gesture = receivePreviewInput(NONE, 'pointer-down', 0);
    const result = receivePreviewScroll(gesture, 60_000);
    expect(result.byUser).toBe(true);
    expect(isPreviewOperating(result.next, 120_000)).toBe(true);
  });

  it('gives INPUT_GRACE_MS after pointer-up', () => {
    let gesture = receivePreviewInput(NONE, 'pointer-down', 0);
    gesture = receivePreviewInput(gesture, 'pointer-up', 5000);
    expect(receivePreviewScroll(gesture, 5000 + INPUT_GRACE_MS).byUser).toBe(
      true,
    );
    expect(
      receivePreviewScroll(gesture, 5000 + INPUT_GRACE_MS + 1).byUser,
    ).toBe(false);
  });
});

describe('receivePreviewInput', () => {
  it('keeps holding on wheel, touch and key', () => {
    expect(receivePreviewInput(HOLDING, 'wheel', 10)).toEqual(HOLDING);
    expect(receivePreviewInput(HOLDING, 'touch', 10)).toEqual(HOLDING);
    expect(receivePreviewInput(HOLDING, 'key', 10)).toEqual(HOLDING);
  });

  it('does not change the state on pointer-up when not holding', () => {
    expect(receivePreviewInput(NONE, 'pointer-up', 10)).toEqual(NONE);
    const active: PreviewGesture = { state: 'active', until: 500 };
    expect(receivePreviewInput(active, 'pointer-up', 10)).toEqual(active);
  });

  it('turns any state into holding on pointer-down', () => {
    expect(receivePreviewInput(NONE, 'pointer-down', 0)).toEqual(HOLDING);
    expect(
      receivePreviewInput({ state: 'active', until: 500 }, 'pointer-down', 0),
    ).toEqual(HOLDING);
  });

  it('never moves the deadline backwards', () => {
    const active: PreviewGesture = { state: 'active', until: 10_000 };
    const afterInput = receivePreviewInput(active, 'wheel', 100);
    expect(isPreviewOperating(afterInput, 10_000)).toBe(true);

    const afterScroll = receivePreviewScroll(active, 100).next;
    expect(isPreviewOperating(afterScroll, 10_000)).toBe(true);
  });

  it('extends the deadline on a later input', () => {
    const first = receivePreviewInput(NONE, 'wheel', 0);
    const second = receivePreviewInput(first, 'wheel', 200);
    expect(isPreviewOperating(second, 200 + INPUT_GRACE_MS)).toBe(true);
    expect(isPreviewOperating(second, 200 + INPUT_GRACE_MS + 1)).toBe(false);
  });
});

describe('isPreviewOperating', () => {
  it('is true while holding', () => {
    expect(isPreviewOperating(HOLDING, 1e9)).toBe(true);
  });

  it('is true within the deadline and false after it', () => {
    const active: PreviewGesture = { state: 'active', until: 500 };
    expect(isPreviewOperating(active, 500)).toBe(true);
    expect(isPreviewOperating(active, 501)).toBe(false);
  });

  it('is false for none', () => {
    expect(isPreviewOperating(NONE, 0)).toBe(false);
  });

  it('does not change the gesture it is given', () => {
    const active: PreviewGesture = { state: 'active', until: 500 };
    isPreviewOperating(active, 900);
    expect(active).toEqual({ state: 'active', until: 500 });
  });
});
