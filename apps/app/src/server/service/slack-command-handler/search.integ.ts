import type { GrowiCommand } from '@growi/slack';
import type { InteractionPayloadAccessor } from '@growi/slack/dist/utils/interaction-payload-accessor';
import type { RespondUtil } from '@growi/slack/dist/utils/respond-util-factory';
import { mock } from 'vitest-mock-extended';

import { getInstance } from '^/test/setup/crowi';

import type { ISearchResult, ISearchResultData } from '~/interfaces/search';
import type Crowi from '~/server/crowi';

import { configManager } from '../config-manager';
import SearchService from '../search';
import ElasticsearchDelegator from '../search-delegator/elasticsearch';
import { setup } from './search';

const HIDE_BY_OWNER = 'security:list-policy:hideRestrictedByOwner';
const HIDE_BY_GROUP = 'security:list-policy:hideRestrictedByGroup';
const TOTAL = 20;

const grant = (value: number) => ({ term: { grant: value } });
const PUBLIC = grant(1);
const SPECIFIED = grant(3);
const OWNER = grant(4);
const USER_GROUP = grant(5);

// matches a sent query whose bool clause has the condition among its items
const queryWithCondition = (
  clause: 'filter' | 'must_not',
  condition: object,
) => ({
  body: {
    query: {
      function_score: {
        query: { bool: { [clause]: expect.arrayContaining([condition]) } },
      },
    },
  },
});

// the parts of the JavaScript handler that these tests call
type SearchCommandHandler = {
  handleCommand: (
    growiCommand: GrowiCommand,
    client: null,
    body: object,
    respondUtil: RespondUtil,
  ) => Promise<void>;
  showNextResults: (
    client: null,
    payload: object,
    accessor: InteractionPayloadAccessor,
    respondUtil: RespondUtil,
  ) => Promise<void>;
};

describe('/growi search', () => {
  let originalHideByOwner: boolean;
  let originalHideByGroup: boolean;
  let originalSiteUrl: string | undefined;
  // only the request to Elasticsearch is replaced; the query is built for real
  let delegator: ElasticsearchDelegator;
  let crowi: Crowi;

  beforeAll(async () => {
    await getInstance();
    originalHideByOwner = configManager.getConfig(HIDE_BY_OWNER);
    originalHideByGroup = configManager.getConfig(HIDE_BY_GROUP);
    // the handler builds page links from the site URL
    originalSiteUrl = configManager.getConfig('app:siteUrl');
    await configManager.updateConfig('app:siteUrl', 'http://growi.example');
  });

  afterAll(async () => {
    await configManager.updateConfig('app:siteUrl', originalSiteUrl, {
      removeIfUndefined: true,
    });
  });

  beforeEach(() => {
    delegator = new ElasticsearchDelegator(mock());
    vi.spyOn(delegator, 'searchKeyword').mockImplementation(
      async (query): Promise<ISearchResult<ISearchResultData>> => {
        const size = 'size' in query ? Number(query.size) : 0;
        const data = Array.from({ length: Math.min(size, TOTAL) }, (_, i) => ({
          _id: `${i}`,
          _score: 1,
          _highlight: undefined,
          _source: { path: `/page${i}`, comment_count: 0 },
        }));
        return { data, meta: { total: TOTAL, hitsCount: data.length } };
      },
    );

    const searchService: SearchService = Object.assign(
      Object.create(SearchService.prototype),
      {
        fullTextSearchDelegator: delegator,
        nqDelegators: { FullTextSearch: delegator },
      },
    );
    crowi = mock<Crowi>({
      searchService,
      appService: { getAppTitle: () => 'GROWI' },
    });
  });

  afterEach(async () => {
    await configManager.updateConfigs({
      [HIDE_BY_OWNER]: originalHideByOwner,
      [HIDE_BY_GROUP]: originalHideByGroup,
    });
  });

  const sentQueries = () =>
    vi.mocked(delegator.searchKeyword).mock.calls.map(([query]) => query);

  const createHandler = () =>
    setup(crowi) as ReturnType<typeof setup> & SearchCommandHandler;

  const search = async (args: string[]) => {
    const respondUtil = mock<RespondUtil>();
    await createHandler().handleCommand(
      {
        growiCommandType: 'search',
        growiCommandArgs: args,
        text: '',
        responseUrl: '',
      },
      null,
      {},
      respondUtil,
    );
    return respondUtil.respond.mock.calls[0][0];
  };

  it('responds with results when pages restricted to the owner are hidden', async () => {
    await configManager.updateConfig(HIDE_BY_OWNER, true);

    const body = await search(['word']);

    expect(body.text).toBe('Successed To Search');
  });

  it('requests 7 pages at a time', async () => {
    await search(['word']);

    expect(sentQueries()).toMatchObject([{ from: 0, size: 7 }]);
  });

  it('requests the following 7 pages when Next is pressed', async () => {
    const accessor = mock<InteractionPayloadAccessor>();
    accessor.firstAction.mockReturnValue(
      mock({
        value: JSON.stringify({ offset: 0, growiCommandArgs: ['word'] }),
      }),
    );
    accessor.getOriginalData.mockReturnValue(null);

    await createHandler().showNextResults(
      null,
      {},
      accessor,
      mock<RespondUtil>(),
    );

    expect(sentQueries()).toMatchObject([{ from: 7, size: 7 }]);
  });

  it.each`
    hideByOwner | hideByGroup | visible
    ${false}    | ${false}    | ${[PUBLIC, SPECIFIED, OWNER, USER_GROUP]}
    ${false}    | ${true}     | ${[PUBLIC, SPECIFIED, OWNER]}
    ${true}     | ${false}    | ${[PUBLIC, USER_GROUP]}
    ${true}     | ${true}     | ${[PUBLIC]}
  `(
    'searches only what a guest may list (hideByOwner: $hideByOwner, hideByGroup: $hideByGroup)',
    async ({ hideByOwner, hideByGroup, visible }) => {
      await configManager.updateConfigs({
        [HIDE_BY_OWNER]: hideByOwner,
        [HIDE_BY_GROUP]: hideByGroup,
      });

      await search(['word']);

      expect(sentQueries()).toMatchObject([
        queryWithCondition('filter', { bool: { should: visible } }),
      ]);
    },
  );

  // a guest belongs to no group, so a group name resolves to no group ID
  it.each`
    operator              | clause
    ${'group:somegroup'}  | ${'filter'}
    ${'-group:somegroup'} | ${'must_not'}
  `(
    'resolves no group for a keyword with $operator',
    async ({ operator, clause }) => {
      await search(['word', operator]);

      expect(sentQueries()).toMatchObject([
        queryWithCondition(clause, { terms: { granted_groups: [] } }),
      ]);
    },
  );
});
