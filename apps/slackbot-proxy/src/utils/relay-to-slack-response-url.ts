import { isValidResponseUrl } from '@growi/slack/dist/utils/response-url-validator';
import axios from 'axios';

export class InvalidResponseUrlError extends Error {
  constructor() {
    super('response_url must be a Slack response URL.');
    this.name = 'InvalidResponseUrlError';
  }
}

/**
 * @param responseUrl taken from the request as-is; a repeated query parameter arrives as an array
 */
export const relayToSlackResponseUrl = async (
  responseUrl: unknown,
  body: unknown,
): Promise<void> => {
  if (typeof responseUrl !== 'string' || !isValidResponseUrl(responseUrl)) {
    throw new InvalidResponseUrlError();
  }

  // A redirect would carry the body to a host that was not validated.
  await axios.post(responseUrl, body, { maxRedirects: 0 });
};
