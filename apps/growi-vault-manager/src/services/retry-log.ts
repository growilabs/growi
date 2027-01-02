import type { Logger } from '@growi/logger';

/**
 * Logs a failure that is retried until it succeeds: an error when `report` is true (see
 * shouldReportRetry), otherwise a debug entry, so a long outage does not flood the log.
 * `message` may give the two entries different texts.
 */
export function logRetryFailure(
  logger: Logger,
  report: boolean,
  payload: Record<string, unknown>,
  message: string | { readonly reported: string; readonly quiet: string },
): void {
  const { reported, quiet } =
    typeof message === 'string'
      ? { reported: message, quiet: message }
      : message;
  if (report) {
    logger.error(payload, reported);
  } else {
    logger.debug(payload, quiet);
  }
}
