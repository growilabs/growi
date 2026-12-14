import axios from 'axios';
import { describe, expect, it, vi } from 'vitest';

import {
  InvalidResponseUrlError,
  relayToSlackResponseUrl,
} from './relay-to-slack-response-url';

vi.mock('axios');

const SLACK_RESPONSE_URL = 'https://hooks.slack.com/actions/T000/111/abcdef';
const body = { text: 'hello', arbitrary: { k: 'v' } };

describe('relayToSlackResponseUrl', () => {
  it('posts the body to a Slack response URL without following redirects', async () => {
    await relayToSlackResponseUrl(SLACK_RESPONSE_URL, body);

    expect(axios.post).toHaveBeenCalledExactlyOnceWith(
      SLACK_RESPONSE_URL,
      body,
      { maxRedirects: 0 },
    );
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
  ])('sends nothing when response_url is %s', async (_label, responseUrl) => {
    await expect(relayToSlackResponseUrl(responseUrl, body)).rejects.toThrow(
      InvalidResponseUrlError,
    );

    expect(axios.post).not.toHaveBeenCalled();
  });
});
