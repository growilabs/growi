import {
  diffTranslations,
  filterToKnownKeys,
  mergeTranslations,
  restoreKeysStillInSource,
} from './translation-diff';

describe('diffTranslations', () => {
  const NO_DIFF = { addedKeys: [], removedKeys: [], changedKeys: [] };

  it('reports nothing when only the key order differs', () => {
    expect(
      diffTranslations({ a: { b: 'x', c: 'y' } }, { a: { c: 'y', b: 'x' } }),
    ).toEqual(NO_DIFF);
  });

  it('reports the leaf key path of each added, removed, and changed value', () => {
    expect(
      diffTranslations(
        { a: { kept: 'x', gone: 'x', reworded: 'x' } },
        { a: { kept: 'x', reworded: 'y', fresh: 'x' } },
      ),
    ).toEqual({
      addedKeys: ['a.fresh'],
      removedKeys: ['a.gone'],
      changedKeys: ['a.reworded'],
    });
  });
});

describe('mergeTranslations', () => {
  it('keeps the existing value for a key POEditor has not translated yet (after is empty)', () => {
    const before = { a: { k1: '既存の訳1', k2: '既存の訳2' } };
    const after = { a: { k1: '新しい訳1', k2: '' } };

    expect(mergeTranslations(before, after)).toEqual({
      a: { k1: '新しい訳1', k2: '既存の訳2' },
    });
  });

  it('does not insert a brand-new key whose only value is an empty string', () => {
    const before = { a: { k1: 'x' } };
    const after = { a: { k1: 'x', k2: '' } };

    expect(mergeTranslations(before, after)).toEqual({ a: { k1: 'x' } });
  });

  it('inserts a brand-new key that has a real (non-empty) value', () => {
    const before = { a: { k1: 'x' } };
    const after = { a: { k1: 'x', k2: 'y' } };

    expect(mergeTranslations(before, after)).toEqual({
      a: { k1: 'x', k2: 'y' },
    });
  });

  it('drops a key genuinely absent from after (a real POEditor term deletion)', () => {
    const before = { a: { k1: 'x', k2: 'y' } };
    const after = { a: { k1: 'x' } };

    expect(mergeTranslations(before, after)).toEqual({ a: { k1: 'x' } });
  });

  it('recurses into nested namespace objects rather than replacing them wholesale', () => {
    const before = {
      a: { nested: { k1: '既存1', k2: '既存2' } },
    };
    const after = {
      a: { nested: { k1: '新規1', k2: '' } },
    };

    expect(mergeTranslations(before, after)).toEqual({
      a: { nested: { k1: '新規1', k2: '既存2' } },
    });
  });

  it('omits a brand-new nested object whose every leaf is empty, rather than writing an empty group', () => {
    const before = { k1: 'existing' };
    const after = { k1: 'existing', grp: { a: '', b: '' } };

    expect(mergeTranslations(before, after)).toEqual({ k1: 'existing' });
  });

  it('keeps a nested object that already existed in before, even if every leaf merges to empty', () => {
    const before = { grp: { a: 'existing' } };
    const after = { grp: { a: '' } };

    expect(mergeTranslations(before, after)).toEqual({
      grp: { a: 'existing' },
    });
  });

  it('matches the raw export when nothing is empty (no behavior change for the fully-translated case)', () => {
    const before = { a: { k1: 'old' } };
    const after = { a: { k1: 'new', k2: 'added' } };

    expect(mergeTranslations(before, after)).toEqual(after);
  });
});

describe('filterToKnownKeys', () => {
  it('drops a candidate leaf whose path does not exist in reference', () => {
    const reference = { a: { k1: 'Admin' } };
    const candidate = { a: { k1: '管理', k2: '日本語のみ' } };

    expect(filterToKnownKeys(reference, candidate)).toEqual({
      a: { k1: '管理' },
    });
  });

  it('keeps a candidate leaf whose path exists in reference, regardless of value', () => {
    const reference = { a: { k1: 'Admin' } };
    const candidate = { a: { k1: '管理' } };

    expect(filterToKnownKeys(reference, candidate)).toEqual({
      a: { k1: '管理' },
    });
  });

  it('omits a nested object that has no surviving leaves', () => {
    const reference = { a: { k1: 'Admin' } };
    const candidate = { a: { k1: '管理' }, grp: { onlyInJa: '日本語のみ' } };

    expect(filterToKnownKeys(reference, candidate)).toEqual({
      a: { k1: '管理' },
    });
  });

  it('recurses into nested objects that partially survive', () => {
    const reference = { a: { k1: 'Admin', k2: 'Second' } };
    const candidate = { a: { k1: '管理', k2: '2番目', k3: '日本語のみ' } };

    expect(filterToKnownKeys(reference, candidate)).toEqual({
      a: { k1: '管理', k2: '2番目' },
    });
  });
});

describe('restoreKeysStillInSource', () => {
  it('restores a leaf missing from after when it still exists in the source language (PR #11935 regression)', () => {
    const before = { ai_sidebar: { sources_one: '{{count}} page référencée' } };
    const after = {};
    const sourceLanguageContent = {
      ai_sidebar: { sources_one: '{{count}} page referenced' },
    };

    expect(
      restoreKeysStillInSource(before, after, sourceLanguageContent),
    ).toEqual({
      ai_sidebar: { sources_one: '{{count}} page référencée' },
    });
  });

  it('leaves a leaf missing from after when it is also gone from the source language (genuine removal)', () => {
    const before = { old_key: 'valeur obsolète' };
    const after = {};
    const sourceLanguageContent = {};

    expect(
      restoreKeysStillInSource(before, after, sourceLanguageContent),
    ).toEqual({});
  });

  it('does not touch a leaf that after already has', () => {
    const before = { a: 'old' };
    const after = { a: 'new' };
    const sourceLanguageContent = { a: 'new-en' };

    expect(
      restoreKeysStillInSource(before, after, sourceLanguageContent),
    ).toEqual({ a: 'new' });
  });

  it('keeps a leaf that after adds, even when before/source never had it', () => {
    const before = {};
    const after = { a: 'new' };
    const sourceLanguageContent = { a: 'new' };

    expect(
      restoreKeysStillInSource(before, after, sourceLanguageContent),
    ).toEqual({ a: 'new' });
  });

  it('recurses into nested objects, restoring only the leaves the source language still declares', () => {
    const before = {
      grp: { still_in_source: 'v-old', truly_removed: 'v-gone' },
    };
    const after = { grp: {} };
    const sourceLanguageContent = { grp: { still_in_source: 'v-en' } };

    expect(
      restoreKeysStillInSource(before, after, sourceLanguageContent),
    ).toEqual({ grp: { still_in_source: 'v-old' } });
  });

  it('omits a nested object with no surviving leaves at all', () => {
    const before = { grp: { truly_removed: 'v-gone' } };
    const after = {};
    const sourceLanguageContent = {};

    expect(
      restoreKeysStillInSource(before, after, sourceLanguageContent),
    ).toEqual({});
  });
});
