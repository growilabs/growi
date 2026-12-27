import ExternalUserGroupRelation from '~/features/external-user-group/server/models/external-user-group-relation';
import {
  parseFacetPagination,
  parseFacetSearchParams,
  toFacetedSearchResult,
} from '~/features/search-attachments/server/routes/apiv1/facet-search-contract';
import { isAttachmentFullTextSearchEnabled } from '~/features/search-attachments/server/services/is-attachment-full-text-search-enabled';
import { resolveAttachmentSearchViewer } from '~/features/search-attachments/server/services/resolve-attachment-search-viewer';
import { SupportedAction } from '~/interfaces/activity';
import type { SearchDelegatorName } from '~/interfaces/named-query';
import type {
  IFacetedSearchResult,
  IFormattedSearchResult,
  ISearchResult,
} from '~/interfaces/search';
import loggerFactory from '~/utils/logger';

import type Crowi from '../crowi';
import UserGroupRelation from '../models/user-group-relation';
import { isSearchError } from '../models/vo/search-error';
import ApiPaginate from '../util/apiPaginate';
import ApiResponse from '../util/apiResponse';

const logger = loggerFactory('growi:routes:search');

/**
 * @swagger
 *
 *   components:
 *     schemas:
 *       ElasticsearchResultMeta:
 *         type: object
 *         properties:
 *           took:
 *             type: number
 *             description: Time Elasticsearch took to execute a search(milliseconds)
 *             example: 34
 *           total:
 *             type: number
 *             description: Number of documents matching search criteria
 *             example: 2
 *           results:
 *             type: number
 *             description: Actual array length of search results
 *             example: 2
 *
 *       ElasticsearchResult:
 *         description: Elasticsearch result v1
 *         type: object
 *         properties:
 *           meta:
 *             $ref: '#/components/schemas/ElasticsearchResultMeta'
 */
export const setup = (crowi: Crowi, app) => {
  const actions: any = {};
  const api: any = {};

  const recordSearchActivity = async (req): Promise<void> => {
    const parameters = {
      ip: req.ip,
      endpoint: req.originalUrl,
      action: SupportedAction.ACTION_SEARCH_PAGE,
      user: req.user?._id,
      snapshot: {
        username: req.user?.username,
      },
    };
    await crowi.activityService.createActivity(parameters);
  };

  /**
   * facet=attachments while attachment search is enabled. The viewer is
   * always the requesting user (guest when not logged in); `sort` / `order`
   * / `type` are not applied (relevance order only). `limit` / `offset`
   * are re-read from the raw query (parseFacetPagination); an invalid value
   * is answered like the other parameter errors of this route:
   * `{ ok: false, code: 400 }` with HTTP 200.
   */
  const searchAttachments = async (req, res, q: string) => {
    const pagination = parseFacetPagination(req.query);
    if (!pagination.ok) {
      return res.json(ApiResponse.error(pagination.message, 400));
    }

    let result: IFacetedSearchResult;
    try {
      const viewer = await resolveAttachmentSearchViewer(req.user);
      const { primary, items } = await crowi.searchService.searchByFacet(
        decodeURIComponent(q),
        viewer,
        { from: pagination.from, size: pagination.size },
      );
      result = toFacetedSearchResult(primary, items);
    } catch (err) {
      logger.error('Failed to search attachments', err);

      if (isSearchError(err)) {
        const { unavailableTermsKeys } = err;
        return res.json(ApiResponse.error(err, 400, { unavailableTermsKeys }));
      }

      return res.json(ApiResponse.error(err));
    }

    await recordSearchActivity(req);

    return res.json(ApiResponse.success(result));
  };

  /**
   * @swagger
   *
   *   /search:
   *     get:
   *       tags: [Search]
   *       operationId: searchPages
   *       summary: /search
   *       description: Search pages
   *       parameters:
   *         - in: query
   *           name: q
   *           schema:
   *             type: string
   *             description: keyword
   *             example: daily report
   *           required: true
   *         - in: query
   *           name: path
   *           schema:
   *             $ref: '#/components/schemas/PagePath'
   *         - in: query
   *           name: offset
   *           schema:
   *             $ref: '#/components/schemas/Offset'
   *         - in: query
   *           name: limit
   *           schema:
   *             $ref: '#/components/schemas/Limit'
   *         - in: query
   *           name: facet
   *           description: |
   *             Optional. `attachments` searches attachment content only while
   *             attachment full-text search is enabled; the data then lists
   *             the parent pages of the hits in relevance order. Each item's
   *             `data` is the same page document the page search returns,
   *             and its `meta` carries `attachmentHits` and, only when the
   *             page itself (path, body or comments) also matches the query,
   *             the page search's `elasticSearchResult` (left out when that
   *             snippet search fails or times out). Items whose page no
   *             longer exists are left out. The response meta carries
   *             `facet`, `total` (always null), `hitsCount` (the number of
   *             items before pages that no longer exist were left out; fewer
   *             than `limit` means no more items) and
   *             `primaryResultIncomplete`; `limit` must then be an integer
   *             from 1 to 200 and `offset` a non-negative integer. While the
   *             feature is enabled, any other value than `pages` /
   *             `attachments` is answered `{ ok: false, code: 400 }`.
   *             Omitted, `pages`, combined with `nq`, or with the feature
   *             disabled, the response is the plain page search.
   *           schema:
   *             type: string
   *             enum: [pages, attachments]
   *       responses:
   *         200:
   *           description: Succeeded to get list of pages.
   *           content:
   *             application/json:
   *               schema:
   *                 allOf:
   *                   - $ref: '#/components/schemas/ApiResponseSuccess'
   *                   - type: object
   *                     properties:
   *                       meta:
   *                         description: |
   *                           Elasticsearch metadata. With `facet=attachments`
   *                           (attachment search enabled) it is the facet meta.
   *                         oneOf:
   *                           - $ref: '#/components/schemas/ElasticsearchResultMeta'
   *                           - type: object
   *                             required: [facet, total, hitsCount, primaryResultIncomplete]
   *                             properties:
   *                               facet:
   *                                 type: string
   *                                 enum: [attachments]
   *                               total:
   *                                 type: number
   *                                 nullable: true
   *                                 description: Always null for facet=attachments
   *                               hitsCount:
   *                                 type: integer
   *                                 description: Number of items before pages that no longer exist were left out
   *                                 example: 12
   *                               primaryResultIncomplete:
   *                                 type: boolean
   *                                 description: true only when the attachment search or its permission lookup failed
   *                       totalCount:
   *                         type: integer
   *                         description: total count of pages
   *                         example: 35
   *                       data:
   *                         type: array
   *                         description: page list; with `facet=attachments`, the parent pages of the hits
   *                         items:
   *                           type: object
   *                           description: |
   *                             A page and its search metadata. The same shape for
   *                             page search and `facet=attachments`.
   *                           required: [data]
   *                           properties:
   *                             data:
   *                               $ref: '#/components/schemas/Page'
   *                             meta:
   *                               type: object
   *                               properties:
   *                                 bookmarkCount:
   *                                   type: integer
   *                                   description: Omitted for a facet=attachments item whose page does not match the query itself
   *                                 elasticSearchResult:
   *                                   type: object
   *                                   description: Page search snippet; for facet=attachments, present only when the page itself also matches the query
   *                                   properties:
   *                                     snippet:
   *                                       type: string
   *                                       nullable: true
   *                                     highlightedPath:
   *                                       type: string
   *                                       nullable: true
   *                                 attachmentHits:
   *                                   type: array
   *                                   description: Only with `facet=attachments`
   *                                   items:
   *                                     $ref: '#/components/schemas/AttachmentHit'
   *         403:
   *           $ref: '#/components/responses/Forbidden'
   *         500:
   *           $ref: '#/components/responses/InternalServerError'
   */
  /**
   * @api {get} /search search page
   * @apiName Search
   * @apiGroup Search
   *
   * @apiParam {String} q keyword
   * @apiParam {String} path
   * @apiParam {String} offset
   * @apiParam {String} limit
   */
  api.search = async (req, res) => {
    const user = req.user;
    const {
      q = null,
      nq = null,
      type = null,
      sort = null,
      order = null,
    } = req.query;
    let paginateOpts: { limit: number; offset: number };

    try {
      paginateOpts = ApiPaginate.parseOptionsForElasticSearch(req.query);
    } catch (e) {
      return res.json(ApiResponse.error(e));
    }

    if (q === null || q === '') {
      return res.json(ApiResponse.error('The param "q" should not empty.'));
    }

    const { searchService } = crowi;
    if (!searchService.isReachable) {
      return res.json(ApiResponse.error('SearchService is not reachable.'));
    }

    // While attachment search is disabled, facet stays unread, as it was
    // before the feature existed.
    if (isAttachmentFullTextSearchEnabled(searchService.isConfigured)) {
      const facetParams = parseFacetSearchParams(req.query);
      if (!facetParams.ok) {
        return res.json(ApiResponse.error(facetParams.message, 400));
      }
      // A named query runs on another delegator, which has no attachment index.
      if (facetParams.facet === 'attachments' && nq == null) {
        return searchAttachments(req, res, q);
      }
    }

    const userGroups =
      user != null
        ? [
            ...(await UserGroupRelation.findAllUserGroupIdsRelatedToUser(user)),
            ...(await ExternalUserGroupRelation.findAllUserGroupIdsRelatedToUser(
              user,
            )),
          ]
        : null;

    const searchOpts = {
      ...paginateOpts,
      type,
      sort,
      order,
    };

    let searchResult: ISearchResult<unknown>;
    let delegatorName: SearchDelegatorName | null;
    try {
      const query = decodeURIComponent(q);
      const nqName = nq ?? decodeURIComponent(nq);
      [searchResult, delegatorName] = await searchService.searchKeyword(
        query,
        nqName,
        user,
        userGroups,
        searchOpts,
      );
    } catch (err) {
      logger.error('Failed to search', err);

      if (isSearchError(err)) {
        const { unavailableTermsKeys } = err;
        return res.json(ApiResponse.error(err, 400, { unavailableTermsKeys }));
      }

      return res.json(ApiResponse.error(err));
    }

    let result: IFormattedSearchResult;
    try {
      result = await searchService.formatSearchResult(
        searchResult,
        delegatorName,
        user,
        userGroups,
      );
    } catch (err) {
      logger.error(err);
      return res.json(ApiResponse.error(err));
    }

    await recordSearchActivity(req);

    return res.json(ApiResponse.success(result));
  };

  actions.api = api;
  return actions;
};
