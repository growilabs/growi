import { mock } from 'vitest-mock-extended';

import type { PoeditorClient } from './poeditor-client.ts';
import {
  type ApprovalReviewer,
  applyStructuralChanges,
  applyTranslationOnlyChanges,
  collectClassifications,
  type I18nLintGate,
  main,
  type PullRequestRef,
  runPull,
  STRUCTURAL_BRANCH,
  type StructuralCombination,
  type StructuralPrPublisher,
  TRANSLATION_ONLY_BRANCH,
  type TranslationOnlyCombination,
  type TranslationOnlyPrPublisher,
  type WriteLocaleFile,
} from './pull-translations.ts';
import {
  type NamespaceSyncEntry,
  SHARED_POEDITOR_PROJECT_ID,
  SYNC_TARGETS,
} from './sync-config.ts';

// A small 3-entry fixture mirroring the shape of the real SYNC_TARGETS
// (admin/translation/commons), injected via `targets` so this test never
// depends on the real locale file paths declared in sync-config.ts.
const TEST_TARGETS: readonly NamespaceSyncEntry[] = [
  {
    namespace: 'admin',
    localeFilePath: (lang) => `locales/${lang}/admin.json`,
  },
  {
    namespace: 'translation',
    localeFilePath: (lang) => `locales/${lang}/translation.json`,
  },
  {
    namespace: 'commons',
    localeFilePath: (lang) => `locales/${lang}/commons.json`,
  },
];

const TEST_LANGUAGES = ['ja_JP', 'zh_CN', 'fr_FR', 'ko_KR'] as const;

// "before" (currently committed) content per namespace, keyed by
// `/base/locales/<lang>/<namespace>.json` -- identical across all 4
// languages for a given namespace, mirroring how a real locale file only
// differs from language to language in its values, not its base shape.
//
// `admin`'s `legacy_only` key is deliberately absent from every language's
// `AFTER_BY_NAMESPACE_LANGUAGE` fixture below, simulating a key that
// predates the POEditor sync and that POEditor's export has never carried
// for any language -- the exact shape of PR #11935's regression. It stays
// in `EN_US_BY_NAMESPACE.admin`, so `restoreKeysStillInSource` must keep it
// out of every combination's `removedKeys` and preserve its existing value.
const BEFORE_BY_NAMESPACE: Readonly<Record<string, string>> = {
  admin: '{"k1":"v1","k2":"v2","legacy_only":"vieux"}',
  translation: '{"t1":"a","t2":"b"}',
  commons: '{"c1":"a","c2":"b"}',
};

// This namespace's current en_US (source language) content -- the reference
// `restoreKeysStillInSource` uses to tell "POEditor hasn't caught up yet"
// apart from "genuinely removed". `admin.k2`/`translation.t1`/`commons.c2`
// are deliberately absent here too, so the existing removal-detection
// scenarios below (zh_CN/fr_FR structural, removing exactly those keys)
// stay genuine removals; `admin.legacy_only` is the one exception, kept
// here to exercise the restore path.
const EN_US_BY_NAMESPACE: Readonly<Record<string, string>> = {
  admin: '{"k1":"v1","legacy_only":"legacy-en"}',
  translation: '{"t2":"b"}',
  commons: '{"c1":"a"}',
};

// "after" (POEditor export) content per namespace+language, deliberately
// mixing all 3 classification kinds across the 12 combinations:
//   translation_only: admin/ja_JP, admin/ko_KR, translation/zh_CN,
//                      commons/zh_CN, commons/ko_KR
//   structural:        admin/zh_CN, translation/ja_JP, translation/fr_FR,
//                      commons/fr_FR
//   no_change:         admin/fr_FR, translation/ko_KR, commons/ja_JP
const AFTER_BY_NAMESPACE_LANGUAGE: Readonly<
  Record<string, Readonly<Record<string, string>>>
> = {
  admin: {
    ja_JP: '{"k1":"CHANGED","k2":"v2"}', // translation_only
    zh_CN: '{"k1":"v1","k3":"v3"}', // structural (removed k2, added k3)
    fr_FR: '{"k1":"v1","k2":"v2"}', // no_change
    ko_KR: '{"k1":"v1","k2":"CHANGED"}', // translation_only
  },
  translation: {
    ja_JP: '{"t1":"a","t2":"b","t3":"c"}', // structural (added t3)
    zh_CN: '{"t1":"CHANGED","t2":"b"}', // translation_only
    fr_FR: '{"t2":"b"}', // structural (removed t1)
    ko_KR: '{"t1":"a","t2":"b"}', // no_change
  },
  commons: {
    ja_JP: '{"c1":"a","c2":"b"}', // no_change
    zh_CN: '{"c1":"CHANGED","c2":"b"}', // translation_only
    fr_FR: '{"c1":"a"}', // structural (removed c2)
    ko_KR: '{"c1":"a","c2":"CHANGED"}', // translation_only
  },
};

/**
 * The POEditor language code each GROWI locale must be converted to before
 * any API call (Requirement 4.1). The shared project holds every namespace,
 * so the export fixtures below are keyed by these codes -- not by a
 * per-namespace project ID, which no longer exists.
 */
const POEDITOR_LANGUAGE_BY_GROWI_LOCALE: Readonly<Record<string, string>> = {
  ja_JP: 'ja',
  zh_CN: 'zh-CN',
  fr_FR: 'fr',
  ko_KR: 'ko',
};

/**
 * One language's whole export as the shared project really returns it: a
 * single JSON object keyed by namespace (NamespaceEnvelope's wire format),
 * assembled from the same per-namespace fixtures the classification
 * expectations are written against.
 */
const COMBINED_EXPORT_BY_POEDITOR_LANGUAGE: Readonly<Record<string, string>> =
  Object.fromEntries(
    TEST_LANGUAGES.map((language) => [
      POEDITOR_LANGUAGE_BY_GROWI_LOCALE[language],
      JSON.stringify(
        Object.fromEntries(
          TEST_TARGETS.map((target) => [
            target.namespace,
            JSON.parse(
              AFTER_BY_NAMESPACE_LANGUAGE[target.namespace][language],
            ) as unknown,
          ]),
        ),
      ),
    ]),
  );

/**
 * Builds a poeditorClient double whose exportTranslations resolves one
 * combined JSON per POEditor language code.
 *
 * An unrecognized language resolves to an empty envelope rather than
 * throwing: a test that asserts "the wrong language code was passed" must
 * fail on that assertion, not crash inside the fixture before reaching it.
 *
 * The return type is left inferred (rather than annotated `PoeditorClient`)
 * so callers keep access to `exportTranslations.mock.calls` — the recorded
 * arguments are what prove the project ID and language code passed to each
 * export call, not just how many calls were made.
 */
const buildPoeditorClient = () => {
  const poeditorClient = mock<PoeditorClient>();
  poeditorClient.exportTranslations.mockImplementation(({ language }) =>
    Promise.resolve({
      ok: true,
      value: COMBINED_EXPORT_BY_POEDITOR_LANGUAGE[language] ?? '{}',
    }),
  );
  return poeditorClient;
};

const buildReadNamespaceFile = () =>
  // biome-ignore lint/suspicious/useAwait: must match ReadNamespaceFile's Promise-returning signature.
  vi.fn(async (absolutePath: string) => {
    const match = /\/base\/locales\/([^/]+)\/(\w+)\.json$/.exec(absolutePath);
    const locale = match?.[1];
    const namespace = match?.[2];
    const content =
      namespace == null
        ? undefined
        : locale === 'en_US'
          ? EN_US_BY_NAMESPACE[namespace]
          : BEFORE_BY_NAMESPACE[namespace];
    if (content == null) {
      throw new Error(`no fixture for ${absolutePath}`);
    }
    return content;
  });

describe('collectClassifications', () => {
  it('exports once per language (4 calls, not 12) from the shared project, while still reading all 12 local locale files plus 3 en_US reference files', async () => {
    // The shared project holds every namespace, so one export per language
    // already carries all 3 namespaces -- exporting per (namespace, language)
    // would be 3x the API calls for the same data. The local "before" files
    // are still one per combination: they live in the repository, one file
    // per namespace per language. On top of that, `restoreKeysStillInSource`
    // needs each namespace's current en_US content once (not once per
    // language, since it does not vary by language) -- 3 more reads.
    const poeditorClient = buildPoeditorClient();
    const readNamespaceFile = buildReadNamespaceFile();

    const result = await collectClassifications({
      poeditorClient,
      targets: TEST_TARGETS,
      languages: TEST_LANGUAGES,
      readNamespaceFile,
      baseDir: '/base',
    });

    expect(result.ok).toBe(true);
    expect(poeditorClient.exportTranslations).toHaveBeenCalledTimes(4);
    expect(readNamespaceFile).toHaveBeenCalledTimes(15);

    // A bare call count would also pass if all 4 calls asked for the same
    // language, so assert the actual set of languages requested -- exactly
    // the 4 non-source languages, each exactly once.
    const requestedLanguages = poeditorClient.exportTranslations.mock.calls
      .map(([input]) => input.language)
      .sort();
    expect(requestedLanguages).toEqual(['fr', 'ja', 'ko', 'zh-CN']);

    for (const [input] of poeditorClient.exportTranslations.mock.calls) {
      expect(input.projectId).toBe(SHARED_POEDITOR_PROJECT_ID);
    }
  });

  it("passes POEditor's own language codes, never GROWI's locale codes, to exportTranslations (Requirement 4.1)", async () => {
    // POEditor rejects `ja_JP` with "Wrong language code", so every export
    // call must carry the converted code. Asserting "no underscore" catches
    // any raw GROWI locale leaking through, not just the ja_JP case.
    const poeditorClient = buildPoeditorClient();

    await collectClassifications({
      poeditorClient,
      targets: TEST_TARGETS,
      languages: TEST_LANGUAGES,
      readNamespaceFile: buildReadNamespaceFile(),
      baseDir: '/base',
    });

    for (const [input] of poeditorClient.exportTranslations.mock.calls) {
      expect(input.language).not.toContain('_');
    }
  });

  it("splits one language's combined export into per-namespace content, classifying each namespace against its own locale file", async () => {
    // The whole correctness risk of the per-language export: three
    // namespaces now arrive in one payload, so a cross-wired split would
    // classify `admin`'s exported content against `commons`'s committed
    // file. The fixtures give each namespace distinguishable keys (k*/t*/c*),
    // so any mix-up turns every combination structural.
    const poeditorClient = buildPoeditorClient();

    const result = await collectClassifications({
      poeditorClient,
      targets: TEST_TARGETS,
      languages: ['ja_JP'],
      readNamespaceFile: buildReadNamespaceFile(),
      baseDir: '/base',
    });

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }

    // ja_JP per the fixture: admin translation_only, translation structural,
    // commons no_change -- three different outcomes out of a single export.
    expect(result.translationOnly).toEqual([
      {
        namespace: 'admin',
        language: 'ja_JP',
        changedKeys: ['k1'],
        absoluteFilePath: '/base/locales/ja_JP/admin.json',
        // `legacy_only` is missing from ja_JP's POEditor export but still
        // declared in en_US, so it is restored from `before` rather than
        // dropped (see `restoreKeysStillInSource`).
        content: { k1: 'CHANGED', k2: 'v2', legacy_only: 'vieux' },
      },
    ]);
    expect(result.structural).toEqual([
      {
        namespace: 'translation',
        language: 'ja_JP',
        addedKeys: ['t3'],
        removedKeys: [],
        markupKeys: [],
        filePath: '/base/locales/ja_JP/translation.json',
        exportedContent: { t1: 'a', t2: 'b', t3: 'c' },
      },
    ]);
    expect(result.skipped).toEqual([]);
  });

  it('separates translation_only and structural combinations into two disjoint groups with no mixing, from a 12-combination input mixing all 3 classification kinds', async () => {
    // A real pull run mixes no_change, translation_only, and structural
    // results across the 12 combinations, and the two output groups must
    // never let a structural result leak into the translationOnly group (or
    // vice versa) -- doing so would let a structural, key-adding-or-removing
    // change auto-merge via the translation_only PR's no-human-review path.
    const poeditorClient = buildPoeditorClient();
    const readNamespaceFile = buildReadNamespaceFile();

    const result = await collectClassifications({
      poeditorClient,
      targets: TEST_TARGETS,
      languages: TEST_LANGUAGES,
      readNamespaceFile,
      baseDir: '/base',
    });

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }

    // Exact membership of each group, keyed by namespace/language only (not
    // asserting on changedKeys/addedKeys/removedKeys here -- covered below).
    const translationOnlyKeys = result.translationOnly
      .map((c) => `${c.namespace}/${c.language}`)
      .sort();
    const structuralKeys = result.structural
      .map((c) => `${c.namespace}/${c.language}`)
      .sort();

    expect(translationOnlyKeys).toEqual(
      [
        'admin/ja_JP',
        'admin/ko_KR',
        'commons/ko_KR',
        'commons/zh_CN',
        'translation/zh_CN',
      ].sort(),
    );
    expect(structuralKeys).toEqual(
      [
        'admin/zh_CN',
        'commons/fr_FR',
        'translation/fr_FR',
        'translation/ja_JP',
      ].sort(),
    );

    // no_change combinations (admin/fr_FR, translation/ko_KR, commons/ja_JP)
    // must appear in neither group.
    const allReported = [...translationOnlyKeys, ...structuralKeys];
    expect(allReported).not.toContain('admin/fr_FR');
    expect(allReported).not.toContain('translation/ko_KR');
    expect(allReported).not.toContain('commons/ja_JP');
    expect(allReported).toHaveLength(9);

    // The airtight form of the invariant: every single element actually
    // classified as `structural` by DiffClassifier must be absent from the
    // translationOnly group's list, checked one-by-one rather than just by
    // group size/non-emptiness. If the grouping logic were buggy -- e.g. it
    // accidentally pushed every result into one array, or mislabeled a
    // structural result as translation_only -- this loop is what would
    // catch it (a bare "both groups are non-empty" assertion would not).
    for (const key of structuralKeys) {
      expect(translationOnlyKeys).not.toContain(key);
    }
    for (const key of translationOnlyKeys) {
      expect(structuralKeys).not.toContain(key);
    }

    // Spot-check the classification payload itself is the real,
    // kind-appropriate shape (not a stub), confirming the grouping
    // consumed DiffClassifier's actual result rather than a hand-built one.
    const adminZhCn = result.structural.find(
      (c) => c.namespace === 'admin' && c.language === 'zh_CN',
    );
    expect(adminZhCn).toEqual({
      namespace: 'admin',
      language: 'zh_CN',
      addedKeys: ['k3'],
      // k2 is genuinely gone (absent from en_US too) and stays flagged;
      // `legacy_only` is also missing from zh_CN's export but still
      // declared in en_US, so it must NOT appear here (PR #11935's
      // regression -- see `restoreKeysStillInSource`).
      removedKeys: ['k2'],
      markupKeys: [],
      // Same reasoning as translationOnly's absoluteFilePath/content above,
      // under different field names (see StructuralCombination's doc
      // comment).
      filePath: '/base/locales/zh_CN/admin.json',
      exportedContent: { k1: 'v1', k3: 'v3', legacy_only: 'vieux' },
    });

    const adminJaJp = result.translationOnly.find(
      (c) => c.namespace === 'admin' && c.language === 'ja_JP',
    );
    expect(adminJaJp).toEqual({
      namespace: 'admin',
      language: 'ja_JP',
      changedKeys: ['k1'],
      // The exported content that was classified, plus the exact file it was
      // classified against, travel with the combination so the apply step
      // (`applyTranslationOnlyChanges`) writes precisely what
      // `DiffClassifier` approved -- see that function's doc comment.
      absoluteFilePath: '/base/locales/ja_JP/admin.json',
      content: { k1: 'CHANGED', k2: 'v2', legacy_only: 'vieux' },
    });
  });

  it('excludes no_change combinations from both groups without treating them as an error', async () => {
    const poeditorClient = mock<PoeditorClient>();
    poeditorClient.exportTranslations.mockResolvedValue({
      ok: true,
      value: JSON.stringify(
        Object.fromEntries(
          TEST_TARGETS.map((target) => [
            target.namespace,
            { only_key: 'same' },
          ]),
        ),
      ),
    });
    const readNamespaceFile = vi.fn(async () => '{"only_key":"same"}');

    const result = await collectClassifications({
      poeditorClient,
      targets: TEST_TARGETS,
      languages: TEST_LANGUAGES,
      readNamespaceFile,
      baseDir: '/base',
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.translationOnly).toEqual([]);
      expect(result.structural).toEqual([]);
    }
  });

  it('preserves an existing translation for a key POEditor has not translated yet, even when another key in the same file genuinely changed (translation_only)', async () => {
    const poeditorClient = mock<PoeditorClient>();
    poeditorClient.exportTranslations.mockResolvedValue({
      ok: true,
      value: JSON.stringify(
        Object.fromEntries(
          TEST_TARGETS.map((target) => [
            target.namespace,
            { k1: 'CHANGED', k2: '', k3: '' },
          ]),
        ),
      ),
    });
    const readNamespaceFile = vi.fn(
      async () => '{"k1":"既存1","k2":"既存2","k3":"既存3"}',
    );

    const result = await collectClassifications({
      poeditorClient,
      targets: TEST_TARGETS,
      languages: TEST_LANGUAGES,
      readNamespaceFile,
      baseDir: '/base',
    });

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    for (const combination of result.translationOnly) {
      expect(combination.changedKeys).toEqual(['k1']);
      expect(combination.content).toEqual({
        k1: 'CHANGED',
        k2: '既存2',
        k3: '既存3',
      });
    }
    expect(result.structural).toEqual([]);
  });

  it('preserves an existing translation for a key POEditor has not translated yet, on the structural (key-added) path too', async () => {
    const poeditorClient = mock<PoeditorClient>();
    poeditorClient.exportTranslations.mockResolvedValue({
      ok: true,
      value: JSON.stringify(
        Object.fromEntries(
          TEST_TARGETS.map((target) => [
            target.namespace,
            { k1: '既存1', k2: '', k3: 'NEW' },
          ]),
        ),
      ),
    });
    const readNamespaceFile = vi.fn(async () => '{"k1":"既存1","k2":"既存2"}');

    const result = await collectClassifications({
      poeditorClient,
      targets: TEST_TARGETS,
      languages: TEST_LANGUAGES,
      readNamespaceFile,
      baseDir: '/base',
    });

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    for (const combination of result.structural) {
      expect(combination.addedKeys).toEqual(['k3']);
      expect(combination.removedKeys).toEqual([]);
      expect(combination.exportedContent).toEqual({
        k1: '既存1',
        k2: '既存2',
        k3: 'NEW',
      });
    }
    expect(result.translationOnly).toEqual([]);
  });

  it('does not propose removing a key still declared in en_US, and preserves its existing translation, even though POEditor has not exported it for this language (PR #11935 regression)', async () => {
    const poeditorClient = mock<PoeditorClient>();
    // POEditor's export for every language is missing `stale_but_still_source`
    // entirely -- not an empty string (that is the separate
    // "not yet translated" case), but the key is simply absent, the exact
    // shape of a POEditor project that predates this key's addition to the
    // repository.
    poeditorClient.exportTranslations.mockResolvedValue({
      ok: true,
      value: JSON.stringify(
        Object.fromEntries(
          TEST_TARGETS.map((target) => [target.namespace, {}]),
        ),
      ),
    });
    // biome-ignore lint/suspicious/useAwait: must match ReadNamespaceFile's Promise-returning signature.
    const readNamespaceFile = vi.fn(async (absolutePath: string) => {
      if (absolutePath.includes('/en_US/')) {
        return '{"stale_but_still_source":"still declared in source"}';
      }
      return '{"stale_but_still_source":"valeur française existante"}';
    });

    const result = await collectClassifications({
      poeditorClient,
      targets: TEST_TARGETS,
      languages: TEST_LANGUAGES,
      readNamespaceFile,
      baseDir: '/base',
    });

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    // No structural change is proposed: the key is missing from POEditor's
    // export, but since en_US still declares it, `classify` never sees it
    // as removed.
    expect(result.structural).toEqual([]);
    expect(result.translationOnly).toEqual([]);
  });

  it('still proposes removing a key that is genuinely gone from en_US too', async () => {
    const poeditorClient = mock<PoeditorClient>();
    poeditorClient.exportTranslations.mockResolvedValue({
      ok: true,
      value: JSON.stringify(
        Object.fromEntries(
          TEST_TARGETS.map((target) => [target.namespace, {}]),
        ),
      ),
    });
    // biome-ignore lint/suspicious/useAwait: must match ReadNamespaceFile's Promise-returning signature.
    const readNamespaceFile = vi.fn(async (absolutePath: string) => {
      // en_US no longer declares `truly_gone` either -- a real removal.
      if (absolutePath.includes('/en_US/')) {
        return '{}';
      }
      return '{"truly_gone":"valeur française obsolète"}';
    });

    const result = await collectClassifications({
      poeditorClient,
      targets: TEST_TARGETS,
      languages: TEST_LANGUAGES,
      readNamespaceFile,
      baseDir: '/base',
    });

    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.structural).toHaveLength(
      TEST_TARGETS.length * TEST_LANGUAGES.length,
    );
    for (const combination of result.structural) {
      expect(combination.removedKeys).toEqual(['truly_gone']);
      expect(combination.exportedContent).toEqual({});
    }
  });

  it('aborts the whole run (reports failure, no grouping) when one combination fails to read', async () => {
    const poeditorClient = buildPoeditorClient();
    // biome-ignore lint/suspicious/useAwait: must match ReadNamespaceFile's Promise-returning signature.
    const readNamespaceFile = vi.fn(async (absolutePath: string) => {
      if (absolutePath === '/base/locales/ja_JP/admin.json') {
        throw new Error('ENOENT: no such file or directory');
      }
      const match = /\/base\/locales\/[^/]+\/(\w+)\.json$/.exec(absolutePath);
      const namespace = match?.[1] as string;
      return BEFORE_BY_NAMESPACE[namespace];
    });

    const result = await collectClassifications({
      poeditorClient,
      targets: TEST_TARGETS,
      languages: TEST_LANGUAGES,
      readNamespaceFile,
      baseDir: '/base',
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.failures).toEqual([
        {
          namespace: 'admin',
          language: 'ja_JP',
          reason: 'read_failed',
          message: 'ENOENT: no such file or directory',
        },
      ]);
    }
  });

  it("aborts the whole run (reports failure, no grouping) when one language's export fails, listing every namespace that language covered", async () => {
    // One export now serves all 3 namespaces of a language, so a failed
    // export takes all 3 combinations down with it. They are reported
    // individually because `CombinationFailure` is (namespace, language)
    // shaped -- naming one arbitrary namespace would hide the other two.
    const poeditorClient = mock<PoeditorClient>();
    poeditorClient.exportTranslations.mockImplementation(
      // biome-ignore lint/suspicious/useAwait: must match PoeditorClient's Promise-returning signature.
      async ({ language }) => {
        if (language === 'zh-CN') {
          return { ok: false, error: { type: 'rate_limited' } };
        }
        return {
          ok: true,
          value: COMBINED_EXPORT_BY_POEDITOR_LANGUAGE[language] ?? '{}',
        };
      },
    );
    const readNamespaceFile = buildReadNamespaceFile();

    const result = await collectClassifications({
      poeditorClient,
      targets: TEST_TARGETS,
      languages: TEST_LANGUAGES,
      readNamespaceFile,
      baseDir: '/base',
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(
        [...result.failures].sort((a, b) =>
          a.namespace.localeCompare(b.namespace),
        ),
      ).toEqual([
        {
          namespace: 'admin',
          language: 'zh_CN',
          reason: 'export_failed',
          error: { type: 'rate_limited' },
        },
        {
          namespace: 'commons',
          language: 'zh_CN',
          reason: 'export_failed',
          error: { type: 'rate_limited' },
        },
        {
          namespace: 'translation',
          language: 'zh_CN',
          reason: 'export_failed',
          error: { type: 'rate_limited' },
        },
      ]);
    }
  });

  it("does not abort the run when one language's combined export is invalid JSON -- that language's namespaces are all skipped, the other languages classify normally", async () => {
    // Unlike read_failed/export_failed, invalid_json does not abort: export
    // is read-only, so a malformed payload is tolerated. The granularity is
    // now per language, because one unparseable export is all there is for
    // every namespace of that language.
    const poeditorClient = mock<PoeditorClient>();
    poeditorClient.exportTranslations.mockImplementation(
      // biome-ignore lint/suspicious/useAwait: must match PoeditorClient's Promise-returning signature.
      async ({ language }) => {
        if (language === 'zh-CN') {
          // Malformed JSON -- triggers invalid_json, not export_failed
          // (PoeditorClient itself reports `ok: true`; the content is what's
          // broken).
          return { ok: true, value: '{not valid json' };
        }
        return {
          ok: true,
          value: COMBINED_EXPORT_BY_POEDITOR_LANGUAGE[language] ?? '{}',
        };
      },
    );
    const readNamespaceFile = buildReadNamespaceFile();

    const result = await collectClassifications({
      poeditorClient,
      targets: TEST_TARGETS,
      languages: TEST_LANGUAGES,
      readNamespaceFile,
      baseDir: '/base',
    });

    // (a) the run does not abort as a whole.
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }

    // (b) the other 3 languages' 9 combinations are still classified
    // normally. Versus the "separates ... into two disjoint groups" test
    // above, the expected groups lose exactly the zh_CN entries.
    const translationOnlyKeys = result.translationOnly
      .map((c) => `${c.namespace}/${c.language}`)
      .sort();
    const structuralKeys = result.structural
      .map((c) => `${c.namespace}/${c.language}`)
      .sort();

    expect(translationOnlyKeys).toEqual(
      ['admin/ja_JP', 'admin/ko_KR', 'commons/ko_KR'].sort(),
    );
    expect(structuralKeys).toEqual(
      ['commons/fr_FR', 'translation/fr_FR', 'translation/ja_JP'].sort(),
    );

    // (c) every namespace of the failed language is surfaced via `skipped`,
    // and none of them appears in either classification group.
    expect(
      [...result.skipped]
        .map((failure) => `${failure.namespace}/${failure.language}`)
        .sort(),
    ).toEqual(['admin/zh_CN', 'commons/zh_CN', 'translation/zh_CN']);
    for (const failure of result.skipped) {
      expect(failure.reason).toBe('invalid_json');
    }
    for (const key of ['admin/zh_CN', 'translation/zh_CN', 'commons/zh_CN']) {
      expect(translationOnlyKeys).not.toContain(key);
      expect(structuralKeys).not.toContain(key);
    }
  });
});

const buildCombination = (
  overrides: Partial<TranslationOnlyCombination> = {},
): TranslationOnlyCombination => ({
  namespace: 'admin',
  language: 'ja_JP',
  absoluteFilePath: '/base/locales/ja_JP/admin.json',
  changedKeys: ['k1'],
  content: { k1: 'CHANGED', k2: 'v2' },
  ...overrides,
});

interface ApplyHarness {
  /**
   * Every collaborator call, in the order it was made. Call *order* is what
   * these tests assert on rather than call counts alone: the gate reads the
   * locale files from disk, so a run that approved before writing them (or
   * before opening the PR that carries the check) would still satisfy every
   * "approval called once" count while validating stale content.
   */
  readonly calls: string[];
  readonly writeLocaleFile: WriteLocaleFile;
  readonly prPublisher: TranslationOnlyPrPublisher;
  readonly approvalReviewer: ApprovalReviewer;
  readonly lintGate: I18nLintGate;
}

const EXISTING_PR_NUMBER = 4242;

const buildApplyHarness = (options: {
  readonly lintGatePasses: boolean;
}): ApplyHarness => {
  const calls: string[] = [];

  const writeLocaleFile = vi.fn((absolutePath: string, _content: string) => {
    calls.push(`write:${absolutePath}`);
    return Promise.resolve();
  });

  // Stateful on purpose: the fake starts with no open translation-only PR and
  // remembers the one `createPr` opens, so running the same flow twice
  // against this harness reproduces the real second-run situation (an
  // unmerged PR is already open) rather than testing the two branches in
  // isolation.
  let openPullRequest: PullRequestRef | null = null;

  const prPublisher = mock<TranslationOnlyPrPublisher>();
  prPublisher.publishBranch.mockImplementation(() => {
    calls.push('publishBranch');
    return Promise.resolve();
  });
  prPublisher.findExistingPr.mockImplementation(() => {
    calls.push('findExistingPr');
    return Promise.resolve(openPullRequest);
  });
  prPublisher.createPr.mockImplementation(() => {
    calls.push('createPr');
    openPullRequest = { number: EXISTING_PR_NUMBER };
    return Promise.resolve(openPullRequest);
  });
  prPublisher.updatePr.mockImplementation(() => {
    calls.push('updatePr');
    return Promise.resolve();
  });

  const approvalReviewer = mock<ApprovalReviewer>();
  approvalReviewer.submitApprovalReview.mockImplementation(() => {
    calls.push('submitApprovalReview');
    return Promise.resolve();
  });

  const lintGate = mock<I18nLintGate>();
  lintGate.run.mockImplementation(() => {
    calls.push('lintGate');
    return Promise.resolve(
      options.lintGatePasses
        ? { ok: true as const }
        : {
            ok: false as const,
            message: 'lint:i18n failed: 3 missing keys in ko_KR/commons.json',
          },
    );
  });

  return { calls, writeLocaleFile, prPublisher, approvalReviewer, lintGate };
};

describe('applyTranslationOnlyChanges', () => {
  it('does nothing at all when the translation-only group is empty', async () => {
    const harness = buildApplyHarness({ lintGatePasses: true });

    const result = await applyTranslationOnlyChanges({
      combinations: [],
      writeLocaleFile: harness.writeLocaleFile,
      prPublisher: harness.prPublisher,
      approvalReviewer: harness.approvalReviewer,
      lintGate: harness.lintGate,
    });

    expect(result).toEqual({ ok: true, outcome: 'no_changes' });
    // No empty auto-merge PR, and no gate run to pay for on an empty diff.
    expect(harness.calls).toEqual([]);
  });

  it('writes the classified content, opens the PR, runs the gate, and only then submits exactly one approving review', async () => {
    const harness = buildApplyHarness({ lintGatePasses: true });
    const combinations = [
      buildCombination(),
      buildCombination({
        namespace: 'commons',
        language: 'ko_KR',
        absoluteFilePath: '/base/locales/ko_KR/commons.json',
        changedKeys: ['c2'],
        content: { c1: 'a', c2: 'CHANGED' },
      }),
    ];

    const result = await applyTranslationOnlyChanges({
      combinations,
      writeLocaleFile: harness.writeLocaleFile,
      prPublisher: harness.prPublisher,
      approvalReviewer: harness.approvalReviewer,
      lintGate: harness.lintGate,
    });

    expect(result).toEqual({
      ok: true,
      outcome: 'approved',
      pullRequest: { number: EXISTING_PR_NUMBER },
      created: true,
    });

    // The whole point of the auto-merge path: the approving review is what
    // satisfies mergify's `#approved-reviews-by >= 1`, so it must come after
    // a passing gate run, which in turn must see the written files.
    expect(harness.calls).toEqual([
      'write:/base/locales/ja_JP/admin.json',
      'write:/base/locales/ko_KR/commons.json',
      'publishBranch',
      'findExistingPr',
      'createPr',
      'lintGate',
      'submitApprovalReview',
    ]);
    expect(harness.approvalReviewer.submitApprovalReview).toHaveBeenCalledTimes(
      1,
    );

    // Each combination's own exported content is written to the exact file it
    // was classified against, serialized the way the repository's locale
    // files are formatted (2-space indent, trailing newline).
    expect(harness.writeLocaleFile).toHaveBeenCalledWith(
      '/base/locales/ja_JP/admin.json',
      `${JSON.stringify({ k1: 'CHANGED', k2: 'v2' }, null, 2)}\n`,
    );
    expect(harness.writeLocaleFile).toHaveBeenCalledWith(
      '/base/locales/ko_KR/commons.json',
      `${JSON.stringify({ c1: 'a', c2: 'CHANGED' }, null, 2)}\n`,
    );

    // The approval goes to the PR that was just opened for this branch.
    expect(harness.approvalReviewer.submitApprovalReview).toHaveBeenCalledWith({
      pullRequest: { number: EXISTING_PR_NUMBER },
    });
    expect(harness.prPublisher.createPr).toHaveBeenCalledWith(
      expect.objectContaining({ headBranch: TRANSLATION_ONLY_BRANCH }),
    );

    // The branch carries exactly this group's files and nothing else. The
    // structural group is classified against the same checkout, so a
    // publisher told to stage the whole working tree would sweep a structural
    // change into this no-human-review pull request.
    expect(harness.prPublisher.publishBranch).toHaveBeenCalledWith(
      expect.objectContaining({
        headBranch: TRANSLATION_ONLY_BRANCH,
        filePaths: [
          '/base/locales/ja_JP/admin.json',
          '/base/locales/ko_KR/commons.json',
        ],
      }),
    );
  });

  it('submits no approving review at all and surfaces the failure when the i18n lint gate fails', async () => {
    // A failing i18n CI gate must stop the change from reaching the default
    // branch. Since the only thing moving this PR into the merge queue is
    // the bot's approving review, "not approving" is exactly what blocks it
    // -- so this test fails loudly if the approval collaborator is touched
    // even once on the failing path.
    const harness = buildApplyHarness({ lintGatePasses: false });

    const result = await applyTranslationOnlyChanges({
      combinations: [buildCombination()],
      writeLocaleFile: harness.writeLocaleFile,
      prPublisher: harness.prPublisher,
      approvalReviewer: harness.approvalReviewer,
      lintGate: harness.lintGate,
    });

    expect(harness.approvalReviewer.submitApprovalReview).toHaveBeenCalledTimes(
      0,
    );
    expect(harness.calls).not.toContain('submitApprovalReview');

    expect(result).toEqual({
      ok: false,
      reason: 'lint_gate_failed',
      pullRequest: { number: EXISTING_PR_NUMBER },
      message: 'lint:i18n failed: 3 missing keys in ko_KR/commons.json',
    });

    // The PR is deliberately left open with its failing check on it, so the
    // maintainer can see what failed.
    expect(harness.prPublisher.createPr).toHaveBeenCalledTimes(1);
  });

  it('updates the already-open PR instead of opening a second one when run twice on the same diff', async () => {
    const harness = buildApplyHarness({ lintGatePasses: true });
    const combinations = [buildCombination()];
    const runOnce = () =>
      applyTranslationOnlyChanges({
        combinations,
        writeLocaleFile: harness.writeLocaleFile,
        prPublisher: harness.prPublisher,
        approvalReviewer: harness.approvalReviewer,
        lintGate: harness.lintGate,
      });

    const firstResult = await runOnce();
    const secondResult = await runOnce();

    expect(firstResult).toMatchObject({ ok: true, created: true });
    expect(secondResult).toMatchObject({ ok: true, created: false });

    // Exactly one PR exists across both runs -- the second run pushed onto the
    // same branch and updated the PR the first run opened.
    expect(harness.prPublisher.createPr).toHaveBeenCalledTimes(1);
    expect(harness.prPublisher.updatePr).toHaveBeenCalledTimes(1);
    expect(harness.prPublisher.updatePr).toHaveBeenCalledWith(
      expect.objectContaining({
        pullRequest: { number: EXISTING_PR_NUMBER },
      }),
    );
    expect(harness.prPublisher.publishBranch).toHaveBeenCalledTimes(2);
  });
});

const buildStructuralCombination = (
  overrides: Partial<StructuralCombination> = {},
): StructuralCombination => ({
  namespace: 'admin',
  language: 'zh_CN',
  addedKeys: ['k3'],
  removedKeys: ['k2'],
  markupKeys: [],
  filePath: '/base/locales/zh_CN/admin.json',
  exportedContent: { k1: 'v1', k3: 'v3' },
  ...overrides,
});

const EXISTING_STRUCTURAL_PR_NUMBER = 9191;

interface StructuralHarness {
  readonly calls: string[];
  readonly writeLocaleFile: WriteLocaleFile;
  readonly prPublisher: StructuralPrPublisher;
}

const buildStructuralHarness = (): StructuralHarness => {
  const calls: string[] = [];

  const writeLocaleFile = vi.fn((absolutePath: string, _content: string) => {
    calls.push(`write:${absolutePath}`);
    return Promise.resolve();
  });

  // Stateful for the same reason as buildApplyHarness's prPublisher fake:
  // running the flow twice against this harness must reproduce the real
  // second-run situation (an unmerged PR already open).
  let openPullRequest: PullRequestRef | null = null;

  const prPublisher = mock<StructuralPrPublisher>();
  prPublisher.dismissApprovals.mockImplementation(() => {
    calls.push('dismissApprovals');
    return Promise.resolve();
  });
  prPublisher.publishBranch.mockImplementation(() => {
    calls.push('publishBranch');
    return Promise.resolve();
  });
  prPublisher.findExistingPr.mockImplementation(() => {
    calls.push('findExistingPr');
    return Promise.resolve(openPullRequest);
  });
  prPublisher.createPr.mockImplementation(() => {
    calls.push('createPr');
    openPullRequest = { number: EXISTING_STRUCTURAL_PR_NUMBER };
    return Promise.resolve(openPullRequest);
  });
  prPublisher.updatePr.mockImplementation(() => {
    calls.push('updatePr');
    return Promise.resolve();
  });

  return { calls, writeLocaleFile, prPublisher };
};

describe('applyStructuralChanges', () => {
  it('does nothing at all when the structural group is empty', async () => {
    const harness = buildStructuralHarness();

    const result = await applyStructuralChanges({
      combinations: [],
      writeLocaleFile: harness.writeLocaleFile,
      prPublisher: harness.prPublisher,
    });

    expect(result).toEqual({ ok: true, outcome: 'no_changes' });
    expect(harness.calls).toEqual([]);
  });

  it('writes the exported content and opens a single review-required PR, with no approval step of any kind', async () => {
    const harness = buildStructuralHarness();
    const combinations = [
      buildStructuralCombination(),
      buildStructuralCombination({
        namespace: 'translation',
        language: 'fr_FR',
        addedKeys: [],
        removedKeys: ['t1'],
        filePath: '/base/locales/fr_FR/translation.json',
        exportedContent: { t2: 'b' },
      }),
    ];

    const result = await applyStructuralChanges({
      combinations,
      writeLocaleFile: harness.writeLocaleFile,
      prPublisher: harness.prPublisher,
    });

    expect(result).toEqual({
      ok: true,
      outcome: 'pr_ready',
      pullRequest: { number: EXISTING_STRUCTURAL_PR_NUMBER },
      created: true,
    });

    // No approval step exists in this call chain at all -- applyStructuralChanges's
    // own signature has no ApprovalReviewer parameter, so there is nothing to
    // assert "was not called" on beyond confirming the calls actually made are
    // exactly these four, in order.
    expect(harness.calls).toEqual([
      'write:/base/locales/zh_CN/admin.json',
      'write:/base/locales/fr_FR/translation.json',
      'findExistingPr',
      'publishBranch',
      'createPr',
    ]);

    expect(harness.writeLocaleFile).toHaveBeenCalledWith(
      '/base/locales/zh_CN/admin.json',
      `${JSON.stringify({ k1: 'v1', k3: 'v3' }, null, 2)}\n`,
    );
    expect(harness.prPublisher.publishBranch).toHaveBeenCalledWith(
      expect.objectContaining({
        headBranch: STRUCTURAL_BRANCH,
        filePaths: [
          '/base/locales/zh_CN/admin.json',
          '/base/locales/fr_FR/translation.json',
        ],
      }),
    );
    expect(harness.prPublisher.createPr).toHaveBeenCalledWith(
      expect.objectContaining({ headBranch: STRUCTURAL_BRANCH }),
    );
  });

  it('updates the already-open structural PR instead of opening a second one when run twice on the same diff', async () => {
    const harness = buildStructuralHarness();
    const combinations = [buildStructuralCombination()];
    const runOnce = () =>
      applyStructuralChanges({
        combinations,
        writeLocaleFile: harness.writeLocaleFile,
        prPublisher: harness.prPublisher,
      });

    const firstResult = await runOnce();
    const secondResult = await runOnce();

    expect(firstResult).toMatchObject({ ok: true, created: true });
    expect(secondResult).toMatchObject({ ok: true, created: false });
    expect(harness.prPublisher.createPr).toHaveBeenCalledTimes(1);
    expect(harness.prPublisher.updatePr).toHaveBeenCalledTimes(1);
    expect(harness.prPublisher.updatePr).toHaveBeenCalledWith(
      expect.objectContaining({
        pullRequest: { number: EXISTING_STRUCTURAL_PR_NUMBER },
      }),
    );
  });
});

describe('applyStructuralChanges and earlier approvals', () => {
  it('withdraws approvals on the open PR before replacing its content', async () => {
    const harness = buildStructuralHarness();
    const run = () =>
      applyStructuralChanges({
        combinations: [buildStructuralCombination()],
        writeLocaleFile: harness.writeLocaleFile,
        prPublisher: harness.prPublisher,
      });
    await run();
    harness.calls.length = 0;

    await run();

    expect(harness.calls.slice(1)).toEqual([
      'findExistingPr',
      'dismissApprovals',
      'publishBranch',
      'updatePr',
    ]);
  });

  it('does not push when the approvals cannot be withdrawn', async () => {
    const harness = buildStructuralHarness();
    const run = () =>
      applyStructuralChanges({
        combinations: [buildStructuralCombination()],
        writeLocaleFile: harness.writeLocaleFile,
        prPublisher: harness.prPublisher,
      });
    await run();
    harness.calls.length = 0;
    vi.mocked(harness.prPublisher.dismissApprovals).mockRejectedValue(
      new Error('status 403'),
    );

    await expect(run()).rejects.toThrow('status 403');

    expect(harness.calls).not.toContain('publishBranch');
  });

  it('lists the keys with markup in the PR body', async () => {
    const harness = buildStructuralHarness();

    await applyStructuralChanges({
      combinations: [
        buildStructuralCombination({
          addedKeys: [],
          removedKeys: [],
          markupKeys: ['how_to.desc'],
        }),
      ],
      writeLocaleFile: harness.writeLocaleFile,
      prPublisher: harness.prPublisher,
    });

    expect(harness.prPublisher.createPr).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.stringContaining('`how_to.desc`'),
      }),
    );
  });
});

describe('collectClassifications with markup', () => {
  it.each`
    before                      | after
    ${'Save'}                   | ${'<b>Save</b>'}
    ${'<a href="/a">Guide</a>'} | ${'<a href="/a">Manual</a>'}
  `(
    'keeps $after out of the automatically approved group',
    async ({ before, after }) => {
      const poeditorClient = mock<PoeditorClient>();
      poeditorClient.exportTranslations.mockResolvedValue({
        ok: true,
        value: JSON.stringify({ admin: { k: after } }),
      });

      const result = await collectClassifications({
        poeditorClient,
        targets: [SYNC_TARGETS[0]],
        languages: ['ja_JP'],
        readNamespaceFile: () => Promise.resolve(JSON.stringify({ k: before })),
      });

      expect(result).toMatchObject({
        ok: true,
        translationOnly: [],
        structural: [{ markupKeys: ['k'] }],
      });
    },
  );
});

describe('translation-only-empty / structural-only integration', () => {
  it('creates only the structural review PR and never touches the approval bot or the translation-only publisher when the translation-only group is empty', async () => {
    // Runs both apply functions the way `runPull`/`main()` would, against a
    // translationOnly=[] / structural=[...] split.
    const translationOnlyHarness = buildApplyHarness({ lintGatePasses: true });
    const structuralHarness = buildStructuralHarness();
    const structuralCombinations = [buildStructuralCombination()];

    const translationOnlyResult = await applyTranslationOnlyChanges({
      combinations: [],
      writeLocaleFile: translationOnlyHarness.writeLocaleFile,
      prPublisher: translationOnlyHarness.prPublisher,
      approvalReviewer: translationOnlyHarness.approvalReviewer,
      lintGate: translationOnlyHarness.lintGate,
    });
    const structuralResult = await applyStructuralChanges({
      combinations: structuralCombinations,
      writeLocaleFile: structuralHarness.writeLocaleFile,
      prPublisher: structuralHarness.prPublisher,
    });

    expect(translationOnlyResult).toEqual({ ok: true, outcome: 'no_changes' });
    expect(structuralResult).toEqual({
      ok: true,
      outcome: 'pr_ready',
      pullRequest: { number: EXISTING_STRUCTURAL_PR_NUMBER },
      created: true,
    });

    // The approval bot is never invoked at all -- not "invoked zero times as
    // a side effect", but structurally never reached, since the empty
    // translation-only group short-circuits before touching any collaborator.
    expect(
      translationOnlyHarness.approvalReviewer.submitApprovalReview,
    ).toHaveBeenCalledTimes(0);
    expect(translationOnlyHarness.calls).toEqual([]);

    // Exactly one PR is created, and it is the structural review PR.
    expect(structuralHarness.prPublisher.createPr).toHaveBeenCalledTimes(1);
    expect(structuralHarness.prPublisher.createPr).toHaveBeenCalledWith(
      expect.objectContaining({ headBranch: STRUCTURAL_BRANCH }),
    );
  });
});

const buildRunPullHarness = () => {
  const translationOnlyHarness = buildApplyHarness({ lintGatePasses: true });
  const structuralHarness = buildStructuralHarness();
  return {
    poeditorClient: buildPoeditorClient(),
    translationOnlyPrPublisher: translationOnlyHarness.prPublisher,
    approvalReviewer: translationOnlyHarness.approvalReviewer,
    lintGate: translationOnlyHarness.lintGate,
    structuralPrPublisher: structuralHarness.prPublisher,
  };
};

describe('runPull', () => {
  it('returns ok:true when collectClassifications, applyTranslationOnlyChanges, and applyStructuralChanges all succeed', async () => {
    const harness = buildRunPullHarness();
    const collectClassificationsFn = vi.fn(async () => ({
      ok: true as const,
      translationOnly: [],
      structural: [],
      skipped: [],
    }));
    const applyTranslationOnlyChangesFn = vi.fn(async () => ({
      ok: true as const,
      outcome: 'no_changes' as const,
    }));
    const applyStructuralChangesFn = vi.fn(async () => ({
      ok: true as const,
      outcome: 'no_changes' as const,
    }));

    const result = await runPull({
      ...harness,
      collectClassificationsFn,
      applyTranslationOnlyChangesFn,
      applyStructuralChangesFn,
    });

    expect(result).toEqual({ ok: true, skipped: [] });
    expect(collectClassificationsFn).toHaveBeenCalledTimes(1);
    expect(applyTranslationOnlyChangesFn).toHaveBeenCalledTimes(1);
    expect(applyStructuralChangesFn).toHaveBeenCalledTimes(1);
  });

  it('aborts before either apply step when collectClassifications reports failure, and reports it in `failures`', async () => {
    const harness = buildRunPullHarness();
    const collectClassificationsFn = vi.fn(async () => ({
      ok: false as const,
      failures: [
        {
          namespace: 'admin' as const,
          language: 'ja_JP',
          reason: 'read_failed' as const,
          message: 'ENOENT',
        },
      ],
    }));
    const applyTranslationOnlyChangesFn = vi.fn();
    const applyStructuralChangesFn = vi.fn();

    const result = await runPull({
      ...harness,
      collectClassificationsFn,
      applyTranslationOnlyChangesFn,
      applyStructuralChangesFn,
    });

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.failures).toEqual([
        'collectClassifications: admin/ja_JP (read_failed)',
      ]);
    }
    expect(applyTranslationOnlyChangesFn).not.toHaveBeenCalled();
    expect(applyStructuralChangesFn).not.toHaveBeenCalled();
  });

  it('runs applyStructuralChanges even when applyTranslationOnlyChanges fails, and aggregates both messages when both fail', async () => {
    const harness = buildRunPullHarness();
    const collectClassificationsFn = vi.fn(async () => ({
      ok: true as const,
      translationOnly: [buildCombination()],
      structural: [buildStructuralCombination()],
      skipped: [],
    }));
    const applyTranslationOnlyChangesFn = vi.fn(async () => ({
      ok: false as const,
      reason: 'lint_gate_failed' as const,
      pullRequest: { number: EXISTING_PR_NUMBER },
      message: 'lint:i18n failed',
    }));
    // biome-ignore lint/suspicious/useAwait: must match applyStructuralChanges's Promise-returning signature.
    const applyStructuralChangesFn = vi.fn(async () => {
      throw new Error('structural publish exploded');
    });

    const result = await runPull({
      ...harness,
      collectClassificationsFn,
      applyTranslationOnlyChangesFn,
      applyStructuralChangesFn,
    });

    expect(applyTranslationOnlyChangesFn).toHaveBeenCalledTimes(1);
    expect(applyStructuralChangesFn).toHaveBeenCalledTimes(1);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.failures).toEqual([
        'applyTranslationOnlyChanges: lint_gate_failed - lint:i18n failed',
        'applyStructuralChanges: structural publish exploded',
      ]);
    }
    // The actual classification.structural array must reach
    // applyStructuralChanges -- not an empty array or unrelated data. An
    // aggregate test that only checks call counts/order would still pass if
    // runPull dropped the real combinations on the floor.
    expect(applyStructuralChangesFn).toHaveBeenCalledWith(
      expect.objectContaining({
        combinations: [buildStructuralCombination()],
      }),
    );
    expect(applyTranslationOnlyChangesFn).toHaveBeenCalledWith(
      expect.objectContaining({
        combinations: [buildCombination()],
      }),
    );
  });

  it('calls applyTranslationOnlyChanges before applyStructuralChanges (gate must see the tree before structural writes land)', async () => {
    const harness = buildRunPullHarness();
    const callOrder: string[] = [];
    const collectClassificationsFn = vi.fn(async () => ({
      ok: true as const,
      translationOnly: [buildCombination()],
      structural: [buildStructuralCombination()],
      skipped: [],
    }));
    // biome-ignore lint/suspicious/useAwait: must match applyTranslationOnlyChanges's Promise-returning signature.
    const applyTranslationOnlyChangesFn = vi.fn(async () => {
      callOrder.push('applyTranslationOnlyChanges');
      return { ok: true as const, outcome: 'no_changes' as const };
    });
    // biome-ignore lint/suspicious/useAwait: must match applyStructuralChanges's Promise-returning signature.
    const applyStructuralChangesFn = vi.fn(async () => {
      callOrder.push('applyStructuralChanges');
      return { ok: true as const, outcome: 'no_changes' as const };
    });

    await runPull({
      ...harness,
      collectClassificationsFn,
      applyTranslationOnlyChangesFn,
      applyStructuralChangesFn,
    });

    expect(callOrder).toEqual([
      'applyTranslationOnlyChanges',
      'applyStructuralChanges',
    ]);
  });
});

describe('main', () => {
  // Every environment variable main() reads, saved and restored as a set so
  // one test's deletion cannot leak into the next.
  const ENV_KEYS = [
    'POEDITOR_API_TOKEN',
    'GITHUB_REPOSITORY',
    'GITHUB_TOKEN',
    'I18N_SYNC_PUBLISH_TOKEN',
    'I18N_SYNC_APPROVAL_TOKEN',
  ] as const;
  const originalEnv = new Map<string, string | undefined>(
    ENV_KEYS.map((key) => [key, process.env[key]]),
  );
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    // A complete, valid configuration by default; each test below narrows it
    // to the one thing it is about.
    process.env.POEDITOR_API_TOKEN = 'test-token';
    process.env.GITHUB_REPOSITORY = 'growilabs/growi';
    process.env.I18N_SYNC_PUBLISH_TOKEN = 'publish-token';
    process.env.I18N_SYNC_APPROVAL_TOKEN = 'approval-token';
    delete process.env.GITHUB_TOKEN;
  });

  afterEach(() => {
    for (const [key, value] of originalEnv) {
      if (value == null) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
    process.exitCode = undefined;
    consoleErrorSpy.mockRestore();
  });

  it('sets a non-zero exit code and does not run the pull sequence when POEDITOR_API_TOKEN is not set', async () => {
    delete process.env.POEDITOR_API_TOKEN;
    const collectClassificationsFn = vi.fn();

    await main({ collectClassificationsFn });

    expect(process.exitCode).toBe(1);
    expect(collectClassificationsFn).not.toHaveBeenCalled();
  });

  it('refuses to run when the approval bot token is missing', async () => {
    delete process.env.I18N_SYNC_APPROVAL_TOKEN;
    const collectClassificationsFn = vi.fn();

    await main({ collectClassificationsFn });

    expect(process.exitCode).toBe(1);
    expect(collectClassificationsFn).not.toHaveBeenCalled();
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      expect.stringContaining('I18N_SYNC_APPROVAL_TOKEN'),
    );
  });

  it('refuses to run when the approval bot token and the publishing token are the same value', async () => {
    // The separation between the pull-request author and the approving
    // identity is the whole reason `ApprovalReviewer` exists as its own
    // interface. One value wired to both roles would silently defeat it --
    // and GitHub refuses a self-approval anyway, so such a run could never
    // merge.
    process.env.I18N_SYNC_PUBLISH_TOKEN = 'same-token';
    process.env.I18N_SYNC_APPROVAL_TOKEN = 'same-token';
    const collectClassificationsFn = vi.fn();

    await main({ collectClassificationsFn });

    expect(process.exitCode).toBe(1);
    expect(collectClassificationsFn).not.toHaveBeenCalled();
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      expect.stringContaining('must be a different identity'),
    );
  });

  it('refuses to run when the repository is not identified', async () => {
    delete process.env.GITHUB_REPOSITORY;
    const collectClassificationsFn = vi.fn();

    await main({ collectClassificationsFn });

    expect(process.exitCode).toBe(1);
    expect(collectClassificationsFn).not.toHaveBeenCalled();
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      expect.stringContaining('GITHUB_REPOSITORY'),
    );
  });

  it('wires the real GitHub adapters, giving the approving identity no way to write content', async () => {
    let capturedApprovalReviewer: ApprovalReviewer | undefined;
    let capturedStructuralPublisher: StructuralPrPublisher | undefined;

    await main({
      collectClassificationsFn: vi.fn(async () => ({
        ok: true as const,
        translationOnly: [],
        structural: [],
        skipped: [],
      })),
      // biome-ignore lint/suspicious/useAwait: must match applyTranslationOnlyChanges's Promise-returning signature.
      applyTranslationOnlyChangesFn: vi.fn(async (options) => {
        capturedApprovalReviewer = options.approvalReviewer;
        return { ok: true as const, outcome: 'no_changes' as const };
      }),
      // biome-ignore lint/suspicious/useAwait: must match applyStructuralChanges's Promise-returning signature.
      applyStructuralChangesFn: vi.fn(async (options) => {
        capturedStructuralPublisher = options.prPublisher;
        return { ok: true as const, outcome: 'no_changes' as const };
      }),
    });

    // The approving identity's adapter carries exactly one capability; there
    // is no method on it that could commit, push, or edit a pull request.
    expect(Object.keys(capturedApprovalReviewer ?? {})).toEqual([
      'submitApprovalReview',
    ]);
    // ...while the structural publisher is a real publisher, with no
    // approval capability of its own.
    expect(Object.keys(capturedStructuralPublisher ?? {}).sort()).toEqual([
      'createPr',
      'dismissApprovals',
      'findExistingPr',
      'publishBranch',
      'updatePr',
    ]);
    expect(capturedStructuralPublisher).not.toHaveProperty(
      'submitApprovalReview',
    );
  });

  it('refuses to run when I18N_SYNC_PUBLISH_TOKEN is not set, even when GITHUB_TOKEN is present', async () => {
    // GitHub Actions exports an unregistered secret as an empty string, not
    // as an unset variable -- `delete` does not model what Actions actually
    // produces here.
    process.env.I18N_SYNC_PUBLISH_TOKEN = '';
    process.env.GITHUB_TOKEN = 'workflow-token';
    const collectClassificationsFn = vi.fn();

    await main({ collectClassificationsFn });

    expect(process.exitCode).toBe(1);
    expect(collectClassificationsFn).not.toHaveBeenCalled();
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      expect.stringContaining('I18N_SYNC_PUBLISH_TOKEN'),
    );
  });

  it('leaves the exit code unset when every step succeeds (success path through main())', async () => {
    await main({
      collectClassificationsFn: vi.fn(async () => ({
        ok: true as const,
        translationOnly: [],
        structural: [],
        skipped: [],
      })),
      applyTranslationOnlyChangesFn: vi.fn(async () => ({
        ok: true as const,
        outcome: 'no_changes' as const,
      })),
      applyStructuralChangesFn: vi.fn(async () => ({
        ok: true as const,
        outcome: 'no_changes' as const,
      })),
    });

    expect(process.exitCode).toBeUndefined();
  });

  it('sets a non-zero exit code when any step reports failure', async () => {
    await main({
      collectClassificationsFn: vi.fn(async () => ({
        ok: true as const,
        translationOnly: [],
        structural: [buildStructuralCombination()],
        skipped: [],
      })),
      applyTranslationOnlyChangesFn: vi.fn(async () => ({
        ok: true as const,
        outcome: 'no_changes' as const,
      })),
      // biome-ignore lint/suspicious/useAwait: must match applyStructuralChanges's Promise-returning signature.
      applyStructuralChangesFn: vi.fn(async () => {
        throw new Error('GitHub API unreachable');
      }),
    });

    expect(process.exitCode).toBe(1);
  });

  it('warns about skipped (invalid_json) combinations on the success path, but leaves the exit code unset', async () => {
    // A combination whose POEditor export failed to parse must never
    // disappear silently even though the overall run still succeeds -- see
    // this file's header comment and the `skipped` field's doc comment.
    await main({
      collectClassificationsFn: vi.fn(async () => ({
        ok: true as const,
        translationOnly: [],
        structural: [],
        skipped: [
          {
            namespace: 'admin' as const,
            language: 'zh_CN',
            reason: 'invalid_json' as const,
            message: 'Unexpected token < in JSON at position 0',
          },
        ],
      })),
      applyTranslationOnlyChangesFn: vi.fn(async () => ({
        ok: true as const,
        outcome: 'no_changes' as const,
      })),
      applyStructuralChangesFn: vi.fn(async () => ({
        ok: true as const,
        outcome: 'no_changes' as const,
      })),
    });

    expect(process.exitCode).toBeUndefined();
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      expect.stringContaining('admin/zh_CN'),
    );
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      expect.stringContaining('Unexpected token < in JSON at position 0'),
    );
  });
});
