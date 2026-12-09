import { mock } from 'vitest-mock-extended';

import type { ChangeProposalService } from '~/features/change-proposal/server';
import { createChangeProposalService } from '~/features/change-proposal/server';
import type Crowi from '~/server/crowi';

import { createCoreServiceGetter } from './core-service';

vi.mock('~/features/change-proposal/server', () => ({
  createChangeProposalService: vi.fn(),
}));

describe('createCoreServiceGetter', () => {
  const crowi = mock<Crowi>();

  beforeEach(() => {
    vi.mocked(createChangeProposalService).mockReset();
    vi.mocked(createChangeProposalService).mockImplementation(() =>
      mock<ChangeProposalService>(),
    );
  });

  it('does not create the core service until the returned function is called', () => {
    createCoreServiceGetter(crowi);

    expect(createChangeProposalService).not.toHaveBeenCalled();
  });

  it('creates the core service once with crowi and returns the same instance on every call', () => {
    const getCoreService = createCoreServiceGetter(crowi);

    const first = getCoreService();
    const second = getCoreService();

    expect(createChangeProposalService).toHaveBeenCalledTimes(1);
    expect(createChangeProposalService).toHaveBeenCalledWith(crowi);
    expect(second).toBe(first);
  });

  it('gives each getter its own core service instance', () => {
    const first = createCoreServiceGetter(crowi)();
    const second = createCoreServiceGetter(crowi)();

    expect(createChangeProposalService).toHaveBeenCalledTimes(2);
    expect(second).not.toBe(first);
  });
});
