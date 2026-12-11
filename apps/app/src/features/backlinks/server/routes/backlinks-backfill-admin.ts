import { SCOPE, type Scope } from '@growi/core/dist/interfaces';
import { ErrorV3 } from '@growi/core/dist/models';
import express, {
  type Request,
  type RequestHandler,
  type Router,
} from 'express';

import {
  SupportedAction,
  type SupportedActionType,
} from '~/interfaces/activity';
import type Crowi from '~/server/crowi';
import { accessTokenParser } from '~/server/middlewares/access-token-parser';
import { generateAddActivityMiddleware } from '~/server/middlewares/add-activity';
import adminRequiredFactory from '~/server/middlewares/admin-required';
import loginRequiredFactory from '~/server/middlewares/login-required';
import type { ApiV3Response } from '~/server/routes/apiv3/interfaces/apiv3-response';
import loggerFactory from '~/utils/logger';

import type { BackfillJobRow } from '../models/parse-backfill-job-row';
import {
  parseBackfillStartRequest,
  readBacklinksBackfillState,
  resumeBackfill,
  startBackfill,
  stopBackfill,
  toBacklinksBackfillJobState,
} from '../services/backfill';

const logger = loggerFactory('growi:features:backlinks:routes:backfill-admin');

const internalError = (res: ApiV3Response, err: unknown, action: string) => {
  logger.error({ err }, `Failed to ${action} the backlinks backfill`);
  // Not forwarding `err`: apiv3Err would serialize the driver's message to the client.
  return res.apiv3Err(
    new ErrorV3(
      `Failed to ${action} the backlinks backfill`,
      'backfill_request_failed',
    ),
    500,
  );
};

const conflict = (res: ApiV3Response, message: string, code: string) =>
  res.apiv3Err(new ErrorV3(message, code), 409);

/**
 * @swagger
 * components:
 *   schemas:
 *     BacklinksBackfillJobState:
 *       type: object
 *       properties:
 *         status:
 *           type: string
 *           enum: [idle, requested, running, stopped, complete, failed]
 *         stopRequested:
 *           type: boolean
 *         processed:
 *           type: integer
 *         runTotal:
 *           type: integer
 *           nullable: true
 *           description: Pages in the run's range, counted at its first claim
 *         skippedPages:
 *           type: integer
 *         coverage:
 *           type: string
 *           enum: [none, partial, all]
 *         coveredSince:
 *           type: string
 *           format: date-time
 *           nullable: true
 *         completedAt:
 *           type: string
 *           format: date-time
 *           nullable: true
 *         lastError:
 *           type: string
 *           nullable: true
 *         failedAttempts:
 *           type: integer
 *           description: Failures in a row with no progress between them
 *         retryAt:
 *           type: string
 *           format: date-time
 *           nullable: true
 *           description: >
 *             When a failed run is retried on its own; null when no retry is due
 *     BacklinksBackfillState:
 *       allOf:
 *         - $ref: '#/components/schemas/BacklinksBackfillJobState'
 *         - type: object
 *           properties:
 *             notIncludedCount:
 *               type: integer
 *               nullable: true
 *               description: >
 *                 Pages a partial coverage does not include yet; null unless coverage is
 *                 partial
 *             notIndexed:
 *               type: object
 *               nullable: true
 *               description: >
 *                 Pages a run skipped that are still not indexed (not saved, trashed, emptied
 *                 or deleted since); null while no skipped page is recorded
 *               required: [count, overCapCount]
 *               properties:
 *                 count:
 *                   type: integer
 *                 overCapCount:
 *                   type: integer
 *                   description: >
 *                     Of count, the pages skipped because their body is over the size limit
 */

/**
 * @swagger
 *
 *    /backlinks-backfill:
 *      get:
 *        tags: [BacklinksBackfill]
 *        security:
 *          - bearer: []
 *          - accessTokenInQuery: []
 *          - accessTokenHeaderAuth: []
 *        summary: Get the state of the backlinks backfill
 *        description: >
 *          Admin only. Requires the `read:admin:app` scope. Where coverage is partial,
 *          `notIncludedCount` is counted on every read over the pages the backfill scans
 *          (neither trashed nor empty), so it is approximate. While skipped pages are
 *          recorded, `notIndexed` is counted on every read too.
 *        responses:
 *          200:
 *            description: The job state
 *            content:
 *              application/json:
 *                schema:
 *                  type: object
 *                  properties:
 *                    state:
 *                      $ref: '#/components/schemas/BacklinksBackfillState'
 *          302:
 *            description: The caller is logged in but not an admin (redirected to /)
 *          403:
 *            description: Not authenticated or insufficient scope
 */

/**
 * @swagger
 *
 *    /backlinks-backfill/start:
 *      post:
 *        tags: [BacklinksBackfill]
 *        security:
 *          - bearer: []
 *          - accessTokenInQuery: []
 *          - accessTokenHeaderAuth: []
 *        summary: Request a new backlinks backfill run over a scope
 *        description: >
 *          Admin only. Requires the `write:admin:app` scope. Writes the request, clears the
 *          previous run's progress, and claims it in this process at once; the run continues
 *          after the response. Refused while a run is active (requested, running, or failed
 *          with a retry due); a date scope (all, maxPages, since) once every page is
 *          covered, and a run over the skipped pages (skipped) while none is recorded, at
 *          any coverage.
 *        requestBody:
 *          required: true
 *          content:
 *            application/json:
 *              schema:
 *                oneOf:
 *                  - type: object
 *                    additionalProperties: false
 *                    required: [kind]
 *                    properties:
 *                      kind:
 *                        type: string
 *                        enum: [all]
 *                  - type: object
 *                    additionalProperties: false
 *                    required: [kind, maxPages]
 *                    properties:
 *                      kind:
 *                        type: string
 *                        enum: [maxPages]
 *                      maxPages:
 *                        type: integer
 *                        minimum: 1
 *                        maximum: 2147483647
 *                        description: The newest N pages of the wiki
 *                  - type: object
 *                    additionalProperties: false
 *                    required: [kind, since]
 *                    properties:
 *                      kind:
 *                        type: string
 *                        enum: [since]
 *                      since:
 *                        type: string
 *                        format: date-time
 *                        description: Pages edited at or after this time; not in the future
 *                  - type: object
 *                    additionalProperties: false
 *                    required: [kind, ignoreSizeCap]
 *                    properties:
 *                      kind:
 *                        type: string
 *                        enum: [skipped]
 *                      ignoreSizeCap:
 *                        type: boolean
 *                        description: >
 *                          Also index the pages skipped for their size, ignoring the size
 *                          limit, at most 100 per run, oldest skip first
 *        responses:
 *          200:
 *            description: >
 *              The job state as the request wrote it, without the page counts (GET
 *              computes those)
 *            content:
 *              application/json:
 *                schema:
 *                  type: object
 *                  properties:
 *                    state:
 *                      $ref: '#/components/schemas/BacklinksBackfillJobState'
 *          400:
 *            description: Invalid scope
 *          409:
 *            description: >
 *              A run is already requested, running or waiting to retry (code
 *              backfill_run_active), every page is already covered for a date scope (code
 *              backfill_already_complete), or no skipped page is recorded for a run over
 *              them (code backfill_no_skipped_pages)
 *          302:
 *            description: The caller is logged in but not an admin (redirected to /)
 *          403:
 *            description: Not authenticated or insufficient scope
 */

/**
 * @swagger
 *
 *    /backlinks-backfill/stop:
 *      post:
 *        tags: [BacklinksBackfill]
 *        security:
 *          - bearer: []
 *          - accessTokenInQuery: []
 *          - accessTokenHeaderAuth: []
 *        summary: Stop the backlinks backfill
 *        description: >
 *          Admin only. Requires the `write:admin:app` scope. Cancels a request not yet
 *          claimed, asks a running run to stop at its next checkpoint (`stopRequested`), or
 *          ends directly as `stopped` a run whose owner's lease has expired or a failed run
 *          waiting to retry.
 *        responses:
 *          200:
 *            description: >
 *              The job state as the stop wrote it, without the page counts (GET
 *              computes those)
 *            content:
 *              application/json:
 *                schema:
 *                  type: object
 *                  properties:
 *                    state:
 *                      $ref: '#/components/schemas/BacklinksBackfillJobState'
 *          409:
 *            description: >
 *              No run is requested, running or waiting to retry (code backfill_not_stoppable)
 *          302:
 *            description: The caller is logged in but not an admin (redirected to /)
 *          403:
 *            description: Not authenticated or insufficient scope
 */

/**
 * @swagger
 *
 *    /backlinks-backfill/resume:
 *      post:
 *        tags: [BacklinksBackfill]
 *        security:
 *          - bearer: []
 *          - accessTokenInQuery: []
 *          - accessTokenHeaderAuth: []
 *        summary: Resume a stopped or failed backlinks backfill run
 *        description: >
 *          Admin only. Requires the `write:admin:app` scope. Requests the run again, keeping
 *          its scope, range and progress, and claims it in this process at once, so it
 *          continues where it stopped. A failed run gets its retries again.
 *        responses:
 *          200:
 *            description: >
 *              The job state as the request wrote it, without the page counts (GET
 *              computes those)
 *            content:
 *              application/json:
 *                schema:
 *                  type: object
 *                  properties:
 *                    state:
 *                      $ref: '#/components/schemas/BacklinksBackfillJobState'
 *          409:
 *            description: The run is neither stopped nor failed (code backfill_not_resumable)
 *          302:
 *            description: The caller is logged in but not an admin (redirected to /)
 *          403:
 *            description: Not authenticated or insufficient scope
 */
export const createBacklinksBackfillAdminRouter = (crowi: Crowi): Router => {
  const router = express.Router();
  const adminOnly = (scope: Scope): RequestHandler[] => [
    accessTokenParser([scope], { acceptLegacy: true }),
    loginRequiredFactory(crowi),
    adminRequiredFactory(crowi),
  ];
  // After the auth chain, before the handler's own checks: a refused or invalid request by an
  // admin is audited as an attempt (rules/activity-recording.md).
  const audited = (): RequestHandler[] => [
    ...adminOnly(SCOPE.WRITE.ADMIN.APP),
    generateAddActivityMiddleware(),
  ];

  // Emit before res.apiv3(): see rules/activity-recording.md.
  const recordActivity = (
    res: ApiV3Response,
    action: SupportedActionType,
  ): void => {
    crowi.events.activity.emit('update', res.locals.activity._id, { action });
  };

  // From the document the write returned, without the page counts: design.md, "Counts shown to
  // the admin".
  const respondWithWrittenState = (res: ApiV3Response, job: BackfillJobRow) =>
    res.apiv3({ state: toBacklinksBackfillJobState(job) });

  // Not awaited: the run continues after the response. It logs its own failures and never rejects.
  const claimNow = (): void => {
    void crowi.pageLinkService.claimBackfillNow();
  };

  router.get(
    '/',
    adminOnly(SCOPE.READ.ADMIN.APP),
    async (_req: Request, res: ApiV3Response) => {
      try {
        return res.apiv3({ state: await readBacklinksBackfillState() });
      } catch (err) {
        return internalError(res, err, 'read');
      }
    },
  );

  router.post('/start', audited(), async (req: Request, res: ApiV3Response) => {
    const parsed = parseBackfillStartRequest(req.body, new Date());
    if (!parsed.ok) {
      return res.apiv3Err(new ErrorV3(parsed.reason, 'invalid_scope'), 400);
    }
    try {
      const result = await startBackfill(parsed.scope, claimNow);
      switch (result.kind) {
        case 'already_complete':
          return conflict(
            res,
            'Backlinks are already indexed for all pages',
            'backfill_already_complete',
          );
        case 'no_skipped_pages':
          return conflict(
            res,
            'No page skipped by a backlinks backfill run is recorded',
            'backfill_no_skipped_pages',
          );
        case 'run_active':
          return conflict(
            res,
            'A backlinks backfill run is already requested, running or waiting to retry',
            'backfill_run_active',
          );
        case 'requested':
          recordActivity(
            res,
            SupportedAction.ACTION_ADMIN_BACKLINKS_BACKFILL_START,
          );
          return respondWithWrittenState(res, result.job);
      }
    } catch (err) {
      return internalError(res, err, 'start');
    }
  });

  router.post('/stop', audited(), async (_req: Request, res: ApiV3Response) => {
    try {
      const result = await stopBackfill();
      switch (result.kind) {
        case 'not_stoppable':
          return conflict(
            res,
            'No backlinks backfill run is requested, running or waiting to retry',
            'backfill_not_stoppable',
          );
        case 'stopped':
          recordActivity(
            res,
            SupportedAction.ACTION_ADMIN_BACKLINKS_BACKFILL_STOP,
          );
          return respondWithWrittenState(res, result.job);
      }
    } catch (err) {
      return internalError(res, err, 'stop');
    }
  });

  router.post(
    '/resume',
    audited(),
    async (_req: Request, res: ApiV3Response) => {
      try {
        const result = await resumeBackfill(claimNow);
        switch (result.kind) {
          case 'not_resumable':
            return conflict(
              res,
              'Only a stopped or failed backlinks backfill run can be resumed',
              'backfill_not_resumable',
            );
          case 'requested':
            recordActivity(
              res,
              SupportedAction.ACTION_ADMIN_BACKLINKS_BACKFILL_RESUME,
            );
            return respondWithWrittenState(res, result.job);
        }
      } catch (err) {
        return internalError(res, err, 'resume');
      }
    },
  );

  return router;
};
