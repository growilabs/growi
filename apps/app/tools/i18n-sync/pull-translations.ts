/**
 * Pulls the translations of every non-source language from POEditor and
 * proposes them as one pull request, which a person reviews. While that pull
 * request is open the sync leaves it alone, so what was reviewed is what
 * merges; later changes are picked up once it is merged or closed.
 */

import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { toPoeditorLanguageCode } from './language-code-map.ts';
import { extractNamespaceContent } from './namespace-envelope.ts';
import {
  createPoeditorClient,
  type PoeditorClient,
} from './poeditor-client.ts';
import {
  createPullRequestPublisher,
  type PullRequestPublisher,
} from './pull-request-publisher.ts';
import { SOURCE_LANGUAGE } from './push-source.ts';
import {
  type NamespaceSyncEntry,
  SHARED_POEDITOR_PROJECT_ID,
  SYNC_TARGETS,
} from './sync-config.ts';
import {
  diffTranslations,
  mergeTranslations,
  restoreKeysStillInSource,
  type TranslationDiff,
} from './translation-diff.ts';

/** en_US is the source language: it is pushed, never pulled. */
export const NON_SOURCE_LANGUAGES = [
  'ja_JP',
  'zh_CN',
  'fr_FR',
  'ko_KR',
] as const;

const APP_ROOT = fileURLToPath(new URL('../../', import.meta.url));

const PR_TITLE = 'chore(i18n): update translations from POEditor';

/** Keeps the pull request body within GitHub's size limit. */
const MAX_LISTED_KEYS_PER_FILE = 50;

type LocaleContent = Readonly<Record<string, unknown>>;

type LocaleExport = Readonly<
  Record<NamespaceSyncEntry['namespace'], LocaleContent>
>;

interface LocaleFileChange {
  readonly namespace: NamespaceSyncEntry['namespace'];
  readonly language: string;
  readonly filePath: string;
  readonly content: LocaleContent;
  readonly diff: TranslationDiff;
}

const readLocaleFile = async (filePath: string): Promise<LocaleContent> => {
  try {
    return JSON.parse(await readFile(filePath, 'utf-8'));
  } catch (cause) {
    throw new Error(`Failed to read ${filePath}`, { cause });
  }
};

/** Throws unless the export is usable for every namespace. */
const exportLanguage = async (
  poeditorClient: PoeditorClient,
  language: string,
): Promise<LocaleExport> => {
  const result = await poeditorClient.exportTranslations({
    projectId: SHARED_POEDITOR_PROJECT_ID,
    language: toPoeditorLanguageCode(language),
  });
  if (!result.ok) {
    throw new Error(`Failed to export ${language} from POEditor`, {
      cause: result.error,
    });
  }

  let combined: unknown;
  try {
    combined = JSON.parse(result.value);
  } catch (cause) {
    throw new Error(`The POEditor export of ${language} is not valid JSON`, {
      cause,
    });
  }

  return Object.fromEntries(
    SYNC_TARGETS.map(({ namespace }) => {
      const content = extractNamespaceContent(combined, namespace);
      if (content == null) {
        throw new Error(
          `The POEditor export of ${language} has no '${namespace}' namespace`,
        );
      }
      return [namespace, content];
    }),
  ) as LocaleExport;
};

const collectChanges = async (
  poeditorClient: PoeditorClient,
  baseDir: string,
): Promise<readonly LocaleFileChange[]> => {
  const exports = await Promise.all(
    NON_SOURCE_LANGUAGES.map(async (language) => ({
      language,
      exported: await exportLanguage(poeditorClient, language),
    })),
  );

  const changes = await Promise.all(
    SYNC_TARGETS.map(async ({ namespace, localeFilePath }) => {
      const source = await readLocaleFile(
        path.join(baseDir, localeFilePath(SOURCE_LANGUAGE)),
      );
      return Promise.all(
        exports.map(async ({ language, exported }) => {
          const filePath = path.join(baseDir, localeFilePath(language));
          const before = await readLocaleFile(filePath);
          const after = restoreKeysStillInSource(
            before,
            exported[namespace],
            source,
          );
          const content = mergeTranslations(before, after);
          return {
            namespace,
            language,
            filePath,
            content,
            diff: diffTranslations(before, content),
          };
        }),
      );
    }),
  );

  return changes
    .flat()
    .filter(({ diff }) => Object.values(diff).some((keys) => keys.length > 0));
};

const describeChange = ({
  namespace,
  language,
  diff,
}: LocaleFileChange): string => {
  const { addedKeys, removedKeys, changedKeys } = diff;
  const keys = [
    ...addedKeys.map((key) => `added \`${key}\``),
    ...removedKeys.map((key) => `removed \`${key}\``),
    ...changedKeys.map((key) => `changed \`${key}\``),
  ];
  const omitted = keys.length - MAX_LISTED_KEYS_PER_FILE;
  return [
    `- \`${language}\` / \`${namespace}\`: ${addedKeys.length} added, ${removedKeys.length} removed, ${changedKeys.length} changed`,
    ...keys.slice(0, MAX_LISTED_KEYS_PER_FILE).map((key) => `  - ${key}`),
    ...(omitted > 0 ? [`  - and ${omitted} more`] : []),
  ].join('\n');
};

export interface RunPullOptions {
  readonly poeditorClient: PoeditorClient;
  readonly publisher: PullRequestPublisher;
  /** The `apps/app` directory of the checkout to update. */
  readonly baseDir: string;
}

export type PullOutcome =
  | { readonly kind: 'no_changes' }
  | { readonly kind: 'pr_already_open'; readonly prNumber: number }
  | { readonly kind: 'pr_opened'; readonly prNumber: number };

export const runPull = async (
  options: RunPullOptions,
): Promise<PullOutcome> => {
  const { poeditorClient, publisher, baseDir } = options;

  const changes = await collectChanges(poeditorClient, baseDir);
  if (changes.length === 0) {
    return { kind: 'no_changes' };
  }

  const openPrNumber = await publisher.findOpenPr();
  if (openPrNumber != null) {
    return { kind: 'pr_already_open', prNumber: openPrNumber };
  }

  await Promise.all(
    changes.map(({ filePath, content }) =>
      writeFile(filePath, `${JSON.stringify(content, null, 2)}\n`),
    ),
  );
  const prNumber = await publisher.openPr({
    filePaths: changes.map(({ filePath }) => filePath),
    title: PR_TITLE,
    body: changes.map(describeChange).join('\n'),
  });
  return { kind: 'pr_opened', prNumber };
};

const describeOutcome = (outcome: PullOutcome): string => {
  switch (outcome.kind) {
    case 'no_changes':
      return 'No translation changes to pull.';
    case 'pr_already_open':
      return `Did nothing: #${outcome.prNumber} is still open. Merge or close it to pull the latest translations.`;
    case 'pr_opened':
      return `Opened #${outcome.prNumber}.`;
  }
};

const requireEnv = (name: string): string => {
  const value = process.env[name];
  if (value == null || value === '') {
    throw new Error(`${name} is not set in the environment`);
  }
  return value;
};

export const main = async (): Promise<void> => {
  try {
    const outcome = await runPull({
      poeditorClient: createPoeditorClient({
        apiToken: requireEnv('POEDITOR_API_TOKEN'),
      }),
      publisher: createPullRequestPublisher({
        token: requireEnv('I18N_SYNC_PUBLISH_TOKEN'),
        repository: requireEnv('GITHUB_REPOSITORY'),
        cwd: APP_ROOT,
      }),
      baseDir: APP_ROOT,
    });
    // biome-ignore lint/suspicious/noConsole: this is a CI script, console output is expected.
    console.log(describeOutcome(outcome));
  } catch (error) {
    // biome-ignore lint/suspicious/noConsole: this is a CI script, console output is expected.
    console.error('Failed to pull translations:', error);
    process.exitCode = 1;
  }
};

// Run only when executed directly, not when imported.
if (
  process.argv[1] != null &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main();
}
