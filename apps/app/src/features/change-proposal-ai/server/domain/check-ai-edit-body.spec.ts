import { checkAiEditBody } from './check-ai-edit-body';

describe('checkAiEditBody', () => {
  const shrinkTo = (baseChars: number, resultChars: number) =>
    checkAiEditBody({
      base: 'k'.repeat(resultChars) + 'D'.repeat(baseChars - resultChars),
      result: 'k'.repeat(resultChars),
    });

  it('refuses a result just below half of a base at the minimum length', () => {
    expect(shrinkTo(400, 199)).toEqual({
      code: 'shrinks-too-much',
      baseChars: 400,
      resultChars: 199,
    });
  });

  it('accepts a result exactly half of the base', () => {
    expect(shrinkTo(400, 200)).toBeNull();
  });

  it('accepts a result just above half of the base', () => {
    expect(shrinkTo(400, 201)).toBeNull();
  });

  it('does not check a base just below the minimum length', () => {
    expect(shrinkTo(399, 1)).toBeNull();
  });

  it('refuses an edit that empties a short body', () => {
    expect(checkAiEditBody({ base: 'short', result: '' })).toEqual({
      code: 'empty-result',
    });
  });

  it('refuses an edit that empties a long body as empty-result', () => {
    expect(shrinkTo(1000, 0)).toEqual({ code: 'empty-result' });
  });
});
