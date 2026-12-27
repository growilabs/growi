import axios from 'axios';
import { describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

import type { WebclientRes } from '~/middlewares/growi-to-slack/add-webclient-response-to-res';

import { GrowiToSlackCtrl, type RespondReqFromGrowi } from './growi-to-slack';

vi.mock('axios');

const SLACK_RESPONSE_URL = 'https://hooks.slack.com/actions/T000/111/abcdef';
const body = { text: 'hello', arbitrary: { k: 'v' } };

const respond = async (responseUrl: string) => {
  // Assigned after creation: mock<T>() auto-stubs the missing keys of nested
  // override objects, so `body.view` would be a function instead of undefined.
  const req = mock<RespondReqFromGrowi>();
  req.headers = { 'x-growi-app-site-url': 'https://growi.example.com' };
  req.body = body;
  const res = mock<WebclientRes>();
  res.status.mockReturnValue(res);

  await new GrowiToSlackCtrl().respondUsingResponseUrl(responseUrl, req, res);

  return res;
};

describe('POST /g2s/respond', () => {
  it('relays the body to a Slack response URL without following redirects', async () => {
    const res = await respond(SLACK_RESPONSE_URL);

    expect(axios.post).toHaveBeenCalledExactlyOnceWith(
      SLACK_RESPONSE_URL,
      body,
      expect.objectContaining({ maxRedirects: 0 }),
    );
    expect(res.status).not.toHaveBeenCalled();
    expect(res.send).toHaveBeenCalledExactlyOnceWith();
  });

  it('responds 400 and sends nothing when response_url is not a Slack response URL', async () => {
    const res = await respond('http://127.0.0.1:39091/collect');

    expect(axios.post).not.toHaveBeenCalled();
    expect(res.status).toHaveBeenCalledExactlyOnceWith(400);
    expect(res.send).toHaveBeenCalledExactlyOnceWith('Failed to respond.');
  });

  it('responds 502 without the error message when the relay fails', async () => {
    vi.mocked(axios.post).mockRejectedValueOnce(
      new Error('connect ECONNREFUSED 127.0.0.1:39091'),
    );

    const res = await respond(SLACK_RESPONSE_URL);

    expect(res.status).toHaveBeenCalledExactlyOnceWith(502);
    expect(res.send).toHaveBeenCalledExactlyOnceWith('Failed to respond.');
  });
});
