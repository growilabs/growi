import { applyStringEdit } from './apply-string-edit';

describe('applyStringEdit', () => {
  it('fails with empty-old-string, without throwing', () => {
    expect(applyStringEdit('abc', { oldString: '', newString: 'y' })).toEqual({
      ok: false,
      failure: { kind: 'empty-old-string' },
    });
  });

  it('fails with not-found', () => {
    expect(applyStringEdit('abc', { oldString: 'z', newString: 'y' })).toEqual({
      ok: false,
      failure: { kind: 'not-found' },
    });
  });

  it('fails with ambiguous when several matches exist without replaceAll', () => {
    const result = applyStringEdit('one\ntwo one\nthree', {
      oldString: 'one',
      newString: '1',
    });
    expect(result).toEqual({
      ok: false,
      failure: {
        kind: 'ambiguous',
        matchCount: 2,
        occurrences: [
          { line: 1, column: 1, context: 'one\ntwo one\nthree' },
          { line: 2, column: 5, context: 'one\ntwo one\nthree' },
        ],
      },
    });
  });

  it('returns at most 3 occurrences while reporting the full match count', () => {
    const result = applyStringEdit('x x x x x', {
      oldString: 'x',
      newString: 'y',
    });
    expect(result).toMatchObject({ ok: false, failure: { kind: 'ambiguous' } });
    if (!result.ok && result.failure.kind === 'ambiguous') {
      expect(result.failure.matchCount).toBe(5);
      expect(result.failure.occurrences).toHaveLength(3);
    }
  });

  it('limits each occurrence context to 120 characters', () => {
    const body = `${'a'.repeat(300)}TARGET${'b'.repeat(300)}TARGET`;
    const result = applyStringEdit(body, {
      oldString: 'TARGET',
      newString: 'y',
    });
    expect(result).toMatchObject({ ok: false, failure: { kind: 'ambiguous' } });
    if (!result.ok && result.failure.kind === 'ambiguous') {
      for (const o of result.failure.occurrences) {
        expect(o.context.length).toBeLessThanOrEqual(120);
        expect(o.context).toContain('TARGET');
      }
    }
  });

  it('replaces every occurrence when replaceAll is set', () => {
    const result = applyStringEdit('a-a-a', {
      oldString: 'a',
      newString: 'b',
      replaceAll: true,
    });
    expect(result).toEqual({ ok: true, body: 'b-b-b' });
  });

  it('treats the replacement text literally (no $ patterns)', () => {
    const result = applyStringEdit('price', {
      oldString: 'price',
      newString: '$& $1',
    });
    expect(result).toEqual({ ok: true, body: '$& $1' });
  });

  it('does not count overlapping matches twice', () => {
    const result = applyStringEdit('aaa', { oldString: 'aa', newString: 'b' });
    expect(result).toEqual({ ok: true, body: 'ba' });
  });

  it('compares strings as-is without normalizing line endings', () => {
    const result = applyStringEdit('a\r\nb', {
      oldString: 'a\nb',
      newString: 'x',
    });
    expect(result).toEqual({
      ok: false,
      failure: { kind: 'not-found' },
    });
  });
});
