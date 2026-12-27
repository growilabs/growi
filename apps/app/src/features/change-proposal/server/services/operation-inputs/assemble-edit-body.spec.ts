import type { StringEdit } from '../../../interfaces';
import {
  assembleEditBody as assembleWithin,
  normalizeLineEndings,
} from './assemble-edit-body';

describe('normalizeLineEndings', () => {
  it('turns CRLF and lone CR into LF', () => {
    expect(normalizeLineEndings('a\r\nb\rc\nd')).toBe('a\nb\nc\nd');
  });
});

describe('assembleEditBody', () => {
  const assembleEditBody = (
    body: string,
    edits: readonly StringEdit[],
    maxBytes = 1000,
  ) => assembleWithin(body, edits, maxBytes);

  it('applies edits in order, each against the previous result', () => {
    expect(
      assembleEditBody('alpha beta', [
        { oldString: 'alpha', newString: 'gamma' },
        { oldString: 'gamma beta', newString: 'done' },
      ]),
    ).toEqual({ ok: true, body: 'done' });
  });

  it('treats the replacement text literally (no $ patterns)', () => {
    expect(
      assembleEditBody('price', [{ oldString: 'price', newString: '$& $1' }]),
    ).toEqual({ ok: true, body: '$& $1' });
  });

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

  it('refuses replaceAll edits whose combined growth exceeds the limit', () => {
    const tenfold = {
      oldString: 'a',
      newString: 'a'.repeat(10),
      replaceAll: true,
    };
    // Unchecked, twenty of these would ask for a string of 10^20 characters
    expect(assembleEditBody('a', Array(20).fill(tenfold))).toEqual({
      ok: false,
      rejection: { code: 'body-too-large' },
    });
  });

  it('measures the limit in UTF-8 bytes and accepts a body exactly at it', () => {
    const edits = [{ oldString: 'a', newString: 'あ', replaceAll: true }];
    expect(assembleEditBody('aaaa', edits, 12)).toEqual({
      ok: true,
      body: 'ああああ',
    });
    expect(assembleEditBody('aaaa', edits, 11)).toEqual({
      ok: false,
      rejection: { code: 'body-too-large' },
    });
  });

  it('reports a failing edit by its position in the list', () => {
    expect(
      assembleEditBody('abc', [
        { oldString: 'a', newString: 'x' },
        { oldString: 'zzz', newString: 'y' },
      ]),
    ).toMatchObject({
      ok: false,
      rejection: { code: 'edit-failed', failure: { editIndex: 1 } },
    });
  });
});
