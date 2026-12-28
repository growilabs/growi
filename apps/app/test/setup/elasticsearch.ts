import { getTestDbConfig } from './mongo/test-db-config';

// Vitest injects VITE_- and VITE_-prefixed .env.test vars into process.env for Node environments.
// Map VITE_-prefixed vars to the names that the app's configManager expects.
const VITE_ENV_MAP: Record<string, string> = {
  VITE_ELASTICSEARCH_URI: 'ELASTICSEARCH_URI',
  VITE_ELASTICSEARCH_VERSION: 'ELASTICSEARCH_VERSION',
  VITE_ELASTICSEARCH_REINDEX_ON_BOOT: 'ELASTICSEARCH_REINDEX_ON_BOOT',
};

for (const [vitestKey, appKey] of Object.entries(VITE_ENV_MAP)) {
  const value = process.env[vitestKey];
  if (value != null) {
    process.env[appKey] = value;
  }
}

// A test that rebuilds the page index deletes it first, and .env.test points at the
// Elasticsearch that the dev server uses. Give each worker an index of its own,
// named like its test database, and remove it afterwards.
if (process.env.ELASTICSEARCH_URI != null) {
  const uri = new URL(process.env.ELASTICSEARCH_URI);
  const index = getTestDbConfig().dbName;
  uri.pathname = `/${index}`;
  process.env.ELASTICSEARCH_URI = uri.href;

  afterAll(async () => {
    try {
      await fetch(
        `${uri.origin}/${index},${index}-tmp?ignore_unavailable=true`,
        { method: 'DELETE' },
      );
    } catch {
      // Most of these tests do not need Elasticsearch, so it may not be running.
    }
  });
}
