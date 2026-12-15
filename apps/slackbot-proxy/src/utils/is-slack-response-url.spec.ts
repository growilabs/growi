import { describe, expect, it } from 'vitest';

import { isSlackResponseUrl } from './is-slack-response-url';

const SLACK_RESPONSE_URL = 'https://hooks.slack.com/actions/T000/111/abcdef';

describe('isSlackResponseUrl', () => {
  it('accepts a Slack response URL', () => {
    expect(isSlackResponseUrl(SLACK_RESPONSE_URL)).toBe(true);
  });

  it.each([
    ['a loopback address', 'http://127.0.0.1:39091/collect'],
    ['an internal service', 'http://pdf-converter:3010/pdf/sync-job'],
    ['an external host', 'https://example.com/collect'],
    ['plain http to the Slack host', 'http://hooks.slack.com/actions/T000'],
    ['a lookalike host', 'https://hooks.slack.com.example.com/actions/T000'],
    ['the Slack host as userinfo', 'https://hooks.slack.com@127.0.0.1/'],
    ['a non-URL string', 'not a url'],
    ['a missing value', undefined],
    [
      'a repeated query parameter',
      [SLACK_RESPONSE_URL, 'http://127.0.0.1:39091/collect'],
    ],
  ])('rejects %s', (_label, value) => {
    expect(isSlackResponseUrl(value)).toBe(false);
  });
});
