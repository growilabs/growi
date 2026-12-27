import {
  combineNamespaceContents,
  extractNamespaceContent,
  wrapSingleNamespace,
} from './namespace-envelope';

describe('combineNamespaceContents', () => {
  it('combines multiple namespace entries into a single JSON keyed by namespace name', () => {
    const result = combineNamespaceContents([
      { namespace: 'admin', content: { title: 'Admin' } },
      { namespace: 'commons', content: { save: 'Save' } },
    ]);

    expect(result).toEqual({
      admin: { title: 'Admin' },
      commons: { save: 'Save' },
    });
  });
});

describe('wrapSingleNamespace', () => {
  it('wraps a single namespace content under the namespace name as the sole key', () => {
    const result = wrapSingleNamespace('translation', { hello: 'Hello' });

    expect(result).toEqual({ translation: { hello: 'Hello' } });
  });
});

describe('extractNamespaceContent', () => {
  it('returns the content of an existing namespace', () => {
    const combined = { admin: { title: 'Admin' }, commons: { save: 'Save' } };

    const result = extractNamespaceContent(combined, 'admin');

    expect(result).toEqual({ title: 'Admin' });
  });

  it.each([
    ['the namespace is absent', { admin: { title: 'Admin' } }],
    ['the namespace is not an object', { commons: 'not-an-object' }],
    ['the export is an array', []],
    ['the export is null', null],
  ])('returns undefined when %s', (_, combined) => {
    expect(extractNamespaceContent(combined, 'commons')).toBeUndefined();
  });
});
