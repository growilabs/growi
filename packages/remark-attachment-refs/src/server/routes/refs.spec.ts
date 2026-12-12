import express from 'express';
import mongoose from 'mongoose';
import request from 'supertest';

import { routesFactory } from './refs.js';

type Page = ReturnType<typeof mongoose.model>;

describe('GET /refs', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const events: string[] = [];

  const setup = () => {
    // the query is a getter so that reading it is recorded in order
    class FakePageQueryBuilder {
      get query() {
        events.push('query-read');
        return {
          select: () => ({ exec: async () => [{ id: 'page-id-1' }] }),
        };
      }
    }

    const addConditionToFilteringByViewerForList = vi.fn(async () => {
      // resolves only after a macrotask, like the group resolution it stands for
      await new Promise((resolve) => setTimeout(resolve, 10));
      events.push('viewer-condition-added');
    });

    const PageModel = Object.assign(
      { find: vi.fn() },
      { PageQueryBuilder: FakePageQueryBuilder },
      { addConditionToFilteringByViewerForList },
    );
    // WHY: Page statics are untyped (the route itself types Page as any)
    vi.spyOn(mongoose, 'model').mockReturnValue(PageModel as unknown as Page);

    const prisma = {
      attachments: {
        findRaw: vi.fn(async () => []),
        findMany: vi.fn(async () => []),
      },
    };

    const crowi = {
      loginRequiredFactory: () => (_req, _res, next) => next(),
      accessTokenParser: () => (_req, _res, next) => next(),
      prisma,
    };

    const app = express();
    app.use(routesFactory(crowi));

    return { app, addConditionToFilteringByViewerForList, prisma };
  };

  beforeEach(() => {
    events.length = 0;
  });

  it('reads the search query only after the viewer condition has been added', async () => {
    const { app, addConditionToFilteringByViewerForList, prisma } = setup();

    const res = await request(app).get('/refs').query({ pagePath: '/Sandbox' });

    expect(res.status).toBe(200);
    expect(addConditionToFilteringByViewerForList).toHaveBeenCalledTimes(1);
    expect(events).toEqual(['viewer-condition-added', 'query-read']);
    expect(prisma.attachments.findRaw).toHaveBeenCalledTimes(1);
  });
});
