import { applyStringEdits } from './string-edits.js';

describe('applyStringEdits', () => {
  it('applies edits in order, each against the previous result', () => {
    const result = applyStringEdits('alpha beta', [
      { oldString: 'alpha', newString: 'gamma' },
      { oldString: 'gamma beta', newString: 'done' },
    ]);
    expect(result).toEqual({ ok: true, body: 'done', replacements: [1, 1] });
  });

  it('returns the body unchanged for an empty edit list', () => {
    expect(applyStringEdits('abc', [])).toEqual({
      ok: true,
      body: 'abc',
      replacements: [],
    });
  });

  it('fails with empty-old-string and the failing index, without throwing', () => {
    const result = applyStringEdits('abc', [
      { oldString: 'a', newString: 'x' },
      { oldString: '', newString: 'y' },
    ]);
    expect(result).toEqual({
      ok: false,
      failure: { kind: 'empty-old-string', editIndex: 1 },
    });
  });

  it('fails with not-found and the failing index', () => {
    const result = applyStringEdits('abc', [
      { oldString: 'a', newString: 'x' },
      { oldString: 'a', newString: 'y' },
    ]);
    expect(result).toEqual({
      ok: false,
      failure: { kind: 'not-found', editIndex: 1 },
    });
  });

  it('fails with ambiguous when several matches exist without replaceAll', () => {
    const result = applyStringEdits('one\ntwo one\nthree', [
      { oldString: 'one', newString: '1' },
    ]);
    expect(result).toEqual({
      ok: false,
      failure: {
        kind: 'ambiguous',
        editIndex: 0,
        matchCount: 2,
        occurrences: [
          { line: 1, column: 1, context: 'one\ntwo one\nthree' },
          { line: 2, column: 5, context: 'one\ntwo one\nthree' },
        ],
      },
    });
  });

  it('returns at most 3 occurrences while reporting the full match count', () => {
    const result = applyStringEdits('x x x x x', [
      { oldString: 'x', newString: 'y' },
    ]);
    expect(result).toMatchObject({ ok: false, failure: { kind: 'ambiguous' } });
    if (!result.ok && result.failure.kind === 'ambiguous') {
      expect(result.failure.matchCount).toBe(5);
      expect(result.failure.occurrences).toHaveLength(3);
    }
  });

  it('limits each occurrence context to 120 characters', () => {
    const body = `${'a'.repeat(300)}TARGET${'b'.repeat(300)}TARGET`;
    const result = applyStringEdits(body, [
      { oldString: 'TARGET', newString: 'y' },
    ]);
    expect(result).toMatchObject({ ok: false, failure: { kind: 'ambiguous' } });
    if (!result.ok && result.failure.kind === 'ambiguous') {
      for (const o of result.failure.occurrences) {
        expect(o.context.length).toBeLessThanOrEqual(120);
        expect(o.context).toContain('TARGET');
      }
    }
  });

  it('replaces every occurrence when replaceAll is set', () => {
    const result = applyStringEdits('a-a-a', [
      { oldString: 'a', newString: 'b', replaceAll: true },
    ]);
    expect(result).toEqual({ ok: true, body: 'b-b-b', replacements: [3] });
  });

  it('treats the replacement text literally (no $ patterns)', () => {
    const result = applyStringEdits('price', [
      { oldString: 'price', newString: '$& $1' },
    ]);
    expect(result).toEqual({ ok: true, body: '$& $1', replacements: [1] });
  });

  it('does not count overlapping matches twice', () => {
    const result = applyStringEdits('aaa', [
      { oldString: 'aa', newString: 'b' },
    ]);
    expect(result).toEqual({ ok: true, body: 'ba', replacements: [1] });
  });

  it('compares strings as-is without normalizing line endings', () => {
    const result = applyStringEdits('a\r\nb', [
      { oldString: 'a\nb', newString: 'x' },
    ]);
    expect(result).toEqual({
      ok: false,
      failure: { kind: 'not-found', editIndex: 0 },
    });
  });
});
