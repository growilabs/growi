import { pathToFileURL } from 'node:url';

import { isAllowedRequest } from './request-policy.js';

const JOB_DIR = '/tmp/page-bulk-export/html/64d2fa8b2f9c1e4a9b5e3d77';

describe('isAllowedRequest', () => {
  describe('allows what a job page legitimately loads', () => {
    it.each([
      ['the page itself', `file://${JOB_DIR}/Sandbox.html`],
      ['a page in a subdirectory', `file://${JOB_DIR}/Sandbox/Child.html`],
      ['the shared stylesheet', `file://${JOB_DIR}/_bulk-export.css`],
      ['an embedded asset', `file://${JOB_DIR}/_bulk-export-assets/a.png`],
      [
        'a path with spaces and non-ASCII characters',
        pathToFileURL(`${JOB_DIR}/日本語 ページ.html`).href,
      ],
      [
        'a file whose name starts with two dots',
        `file://${JOB_DIR}/..foo.html`,
      ],
      ['a file URL with a query', `file://${JOB_DIR}/_bulk-export.css?v=1`],
      ['an inline data: URI', 'data:font/woff2;base64,AAAA'],
    ])('%s', (_label, url) => {
      expect(isAllowedRequest(url, JOB_DIR)).toBe(true);
    });
  });

  describe('blocks everything else', () => {
    it.each([
      ['a file outside the export area', 'file:///etc/passwd'],
      [
        "another job's file",
        'file:///tmp/page-bulk-export/html/000000000000000000000000/Secret.html',
      ],
      [
        'a sibling directory sharing the job dir as a name prefix',
        `file://${JOB_DIR}-other/Secret.html`,
      ],
      ['the job directory itself', `file://${JOB_DIR}`],
      ['the parent of the job directory', 'file:///tmp/page-bulk-export/html/'],
      [
        'a traversal out of the job directory',
        `file://${JOB_DIR}/../../../../etc/passwd`,
      ],
      [
        'a percent-encoded traversal',
        `file://${JOB_DIR}/%2e%2e/%2e%2e/secret.txt`,
      ],
      ['an encoded path separator', `file://${JOB_DIR}/..%2f..%2fsecret.txt`],
      ['a file URL with a host', 'file://fileserver/share/secret.txt'],
      ['an http URL', 'http://169.254.169.254/latest/meta-data/'],
      ['an https URL', 'https://example.com/image.png'],
      ['a WebSocket URL', 'ws://localhost:3000/'],
      ['an ftp URL', 'ftp://example.com/file'],
    ])('%s', (_label, url) => {
      expect(isAllowedRequest(url, JOB_DIR)).toBe(false);
    });
  });
});
