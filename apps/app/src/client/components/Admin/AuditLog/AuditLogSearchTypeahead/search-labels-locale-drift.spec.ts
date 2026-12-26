import fs from 'node:fs';
import path from 'node:path';

import { AUDITLOG_SEARCH_SCOPES } from './search-scopes';

const LOCALES = ['en_US', 'fr_FR', 'ja_JP', 'ko_KR', 'zh_CN'] as const;

const NAMESPACE = 'admin';
const KEY_PREFIX = 'audit_log_management';

// The single agreement on which label keys this feature uses (paths under KEY_PREFIX).
const SEARCH_LABEL_KEYS = [
  'search.placeholder',
  'search.scope_selector',
  'search.scope.all',
  'search.scope.username',
  'search.scope.endpoint',
  'search.header.username',
  'search.header.endpoint',
  'search.fetch_failed',
  'search.no_match',
  'export_endpoints.label',
  'export_endpoints.remove',
] as const;

const toFullKey = (key: string): string => `${NAMESPACE}:${KEY_PREFIX}.${key}`;

const readAdminLocale = (locale: string): unknown => {
  const localePath = path.resolve(
    import.meta.dirname,
    `../../../../../../public/static/locales/${locale}/${NAMESPACE}.json`,
  );
  return JSON.parse(fs.readFileSync(localePath, 'utf-8'));
};

// Mirrors i18next resolution: nsSeparator ':' then keySeparator '.' (config/i18next.config.mjs).
const resolveKey = (namespaceJson: unknown, fullKey: string): unknown => {
  const [namespace, keyPath] = fullKey.split(':');
  expect(namespace).toBe(NAMESPACE);

  return keyPath.split('.').reduce<unknown>((acc, segment) => {
    if (acc != null && typeof acc === 'object') {
      return (acc as Record<string, unknown>)[segment];
    }
    return undefined;
  }, namespaceJson);
};

describe('auditlog endpoint search label keys resolve in every locale', () => {
  const fullKeys = SEARCH_LABEL_KEYS.map(toFullKey);

  it('covers every label key declared by AUDITLOG_SEARCH_SCOPES', () => {
    const scopeKeys = AUDITLOG_SEARCH_SCOPES.flatMap((definition) => [
      definition.labelKey,
      definition.buttonLabelKey,
    ]);

    expect(scopeKeys.length).toBeGreaterThan(0);
    for (const key of scopeKeys) {
      expect(fullKeys).toContain(key);
    }
  });

  describe.each(LOCALES)('%s', (locale) => {
    const adminLocale = readAdminLocale(locale);

    it.each(
      fullKeys.map((key): [string] => [key]),
    )('%s resolves to a non-empty translated string', (key) => {
      const value = resolveKey(adminLocale, key);
      expect(typeof value).toBe('string');
      expect((value as string).trim().length).toBeGreaterThan(0);
    });
  });
});
