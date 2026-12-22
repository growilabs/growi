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
});
