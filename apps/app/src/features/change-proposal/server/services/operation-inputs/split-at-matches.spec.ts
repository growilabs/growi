import { splitAtMatches } from './split-at-matches';

describe('splitAtMatches', () => {
  it('fails with empty-old-string, without throwing', () => {
    expect(splitAtMatches('abc', { oldString: '' })).toEqual({
      ok: false,
      failure: { kind: 'empty-old-string' },
    });
  });

  it('fails with not-found', () => {
    expect(splitAtMatches('abc', { oldString: 'z' })).toEqual({
      ok: false,
      failure: { kind: 'not-found' },
    });
  });

  it('fails with ambiguous when several matches exist without replaceAll', () => {
    const result = splitAtMatches('one\ntwo one\nthree', {
      oldString: 'one',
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
    const result = splitAtMatches('x x x x x', {
      oldString: 'x',
    });
    expect(result).toMatchObject({ ok: false, failure: { kind: 'ambiguous' } });
    if (!result.ok && result.failure.kind === 'ambiguous') {
      expect(result.failure.matchCount).toBe(5);
      expect(result.failure.occurrences).toHaveLength(3);
    }
  });

  it('limits each occurrence context to 120 characters', () => {
    const body = `${'a'.repeat(300)}TARGET${'b'.repeat(300)}TARGET`;
    const result = splitAtMatches(body, {
      oldString: 'TARGET',
    });
    expect(result).toMatchObject({ ok: false, failure: { kind: 'ambiguous' } });
    if (!result.ok && result.failure.kind === 'ambiguous') {
      for (const o of result.failure.occurrences) {
        expect(o.context.length).toBeLessThanOrEqual(120);
        expect(o.context).toContain('TARGET');
      }
    }
  });

  it('splits at every match when replaceAll is set', () => {
    expect(
      splitAtMatches('a-a-b', { oldString: 'a', replaceAll: true }),
    ).toEqual({
      ok: true,
      pieces: ['', '-', '-b'],
    });
  });

  it('does not count overlapping matches twice', () => {
    expect(splitAtMatches('aaa', { oldString: 'aa' })).toEqual({
      ok: true,
      pieces: ['', 'a'],
    });
  });

  it('compares strings as-is without normalizing line endings', () => {
    const result = splitAtMatches('a\r\nb', {
      oldString: 'a\nb',
    });
    expect(result).toEqual({
      ok: false,
      failure: { kind: 'not-found' },
    });
  });
});
