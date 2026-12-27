import { isValidResponseUrl } from '@growi/slack/dist/utils/response-url-validator';

/**
 * @param value taken from the request as-is; a repeated query parameter arrives as an array
 */
export const isSlackResponseUrl = (value: unknown): value is string =>
  typeof value === 'string' && isValidResponseUrl(value);
