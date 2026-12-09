import { assembleEditBody, normalizeLineEndings } from './assemble-edit-body';

describe('normalizeLineEndings', () => {
  it('turns CRLF and lone CR into LF', () => {
    expect(normalizeLineEndings('a\r\nb\rc\nd')).toBe('a\nb\nc\nd');
  });
});

describe('assembleEditBody', () => {
  it('applies LF edits to a CRLF page body and returns an LF body', () => {
    const result = assembleEditBody('# Title\r\nfoo\r\nbar\r\n', [
      { oldString: 'foo\nbar', newString: 'foo\nbaz' },
    ]);
    expect(result).toEqual({
      ok: true,
      body: '# Title\nfoo\nbaz\n',
      normalizedBase: '# Title\nfoo\nbar\n',
    });
  });

  it('normalizes line endings in edits that carry CRLF too', () => {
    const result = assembleEditBody('a\nb\nc', [
      { oldString: 'a\r\nb', newString: 'x\r\ny' },
    ]);
    expect(result).toMatchObject({ ok: true, body: 'x\ny\nc' });
  });

  it('returns the edit failure instead of throwing', () => {
    const notFound = assembleEditBody('abc', [
      { oldString: 'zzz', newString: 'y' },
    ]);
    expect(notFound).toEqual({
      ok: false,
      rejection: {
        code: 'edit-failed',
        failure: { kind: 'not-found', editIndex: 0 },
      },
    });

    const ambiguous = assembleEditBody('aa', [
      { oldString: 'a', newString: 'b' },
    ]);
    expect(ambiguous).toMatchObject({
      ok: false,
      rejection: {
        code: 'edit-failed',
        failure: { kind: 'ambiguous', matchCount: 2 },
      },
    });

    const empty = assembleEditBody('abc', [{ oldString: '', newString: 'y' }]);
    expect(empty).toMatchObject({
      ok: false,
      rejection: {
        code: 'edit-failed',
        failure: { kind: 'empty-old-string' },
      },
    });
  });

  describe('large-deletion check', () => {
    // the removed chunk is a distinct run so each edit matches exactly once
    const shrinkTo = (baseChars: number, resultChars: number) => {
      const removed = baseChars - resultChars;
      const base = 'k'.repeat(resultChars) + 'D'.repeat(removed);
      return assembleEditBody(base, [
        { oldString: 'D'.repeat(removed), newString: '' },
      ]);
    };

    it('refuses a result just below half of a base at the minimum length', () => {
      expect(shrinkTo(400, 199)).toEqual({
        ok: false,
        rejection: {
          code: 'shrinks-too-much',
          baseChars: 400,
          resultChars: 199,
        },
      });
    });

    it('accepts a result exactly half of the base', () => {
      expect(shrinkTo(400, 200)).toMatchObject({ ok: true });
    });

    it('accepts a result just above half of the base', () => {
      expect(shrinkTo(400, 201)).toMatchObject({ ok: true });
    });

    it('does not check a base just below the minimum length', () => {
      expect(shrinkTo(399, 1)).toMatchObject({ ok: true });
    });

    it('measures the base after line-ending normalization', () => {
      // 200 lines of 'x\r\n' = 600 raw chars, 400 normalized chars
      const base = 'k\r\n'.repeat(99) + 'D\r\n'.repeat(101);
      const result = assembleEditBody(base, [
        { oldString: 'D\n'.repeat(101), newString: '' },
      ]);
      expect(result).toMatchObject({
        ok: false,
        rejection: {
          code: 'shrinks-too-much',
          baseChars: 400,
          resultChars: 198,
        },
      });
    });

    it('refuses an edit that empties a short body', () => {
      expect(
        assembleEditBody('short', [{ oldString: 'short', newString: '' }]),
      ).toEqual({ ok: false, rejection: { code: 'empty-result' } });
    });

    it('refuses an edit that empties a long body as empty-result', () => {
      expect(shrinkTo(1000, 0)).toEqual({
        ok: false,
        rejection: { code: 'empty-result' },
      });
    });
  });
});
