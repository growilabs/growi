import type {
  ApprovalView,
  OperationStatus,
  OperationView,
  RequesterProposalState,
  ViewerRole,
} from '../../../interfaces';
import {
  type DecisionRole,
  deriveDecisionRole,
  deriveOperationDecision,
  hasSamePageApprovable,
  selectApprovableOperations,
  selectPendingOperations,
  selectSwitchablePerPageNotifications,
} from './derive-decision';

const approval: ApprovalView = {
  by: { id: 'u1', username: 'u1', name: 'U One' },
  at: '2026-01-01T00:00:00.000Z',
  channel: 'ui',
  byRequester: false,
};

const operation = (
  key: string,
  overrides: Partial<OperationView> = {},
): OperationView => ({
  key,
  type: 'edit',
  status: 'pending',
  page: { id: 'page-1', path: '/p1' },
  ...overrides,
});

describe('deriveDecisionRole', () => {
  it.each<{
    role: ViewerRole;
    isGuest: boolean;
    isReadOnly: boolean;
    expected: DecisionRole | null;
  }>([
    {
      role: 'requester',
      isGuest: false,
      isReadOnly: false,
      expected: 'requester',
    },
    { role: 'requester', isGuest: false, isReadOnly: true, expected: null },
    { role: 'requester', isGuest: true, isReadOnly: false, expected: null },
    { role: 'requester', isGuest: true, isReadOnly: true, expected: null },
    {
      role: 'reviewer',
      isGuest: false,
      isReadOnly: false,
      expected: 'reviewer',
    },
    { role: 'reviewer', isGuest: false, isReadOnly: true, expected: null },
    { role: 'reviewer', isGuest: true, isReadOnly: false, expected: null },
    { role: 'reviewer', isGuest: true, isReadOnly: true, expected: null },
    { role: 'other', isGuest: false, isReadOnly: false, expected: null },
    { role: 'other', isGuest: false, isReadOnly: true, expected: null },
    { role: 'other', isGuest: true, isReadOnly: false, expected: null },
    { role: 'other', isGuest: true, isReadOnly: true, expected: null },
  ])('is $expected for role=$role guest=$isGuest readOnly=$isReadOnly', ({
    role,
    isGuest,
    isReadOnly,
    expected,
  }) => {
    expect(deriveDecisionRole(role, { isGuest, isReadOnly })).toBe(expected);
  });
});

describe('deriveOperationDecision', () => {
  it('is approvable when pending without an approval', () => {
    expect(deriveOperationDecision(operation('a'))).toBe('approvable');
  });

  it('is awaiting apply when pending with an approval', () => {
    expect(deriveOperationDecision(operation('a', { approval }))).toBe(
      'awaiting-apply',
    );
  });

  it.each<OperationStatus>([
    'applied',
    'failed',
    'stale',
    'skipped',
    'reverted',
    'revert-refused',
  ])('is null when the status is %s, even with an approval', (status) => {
    expect(deriveOperationDecision(operation('a', { status }))).toBeNull();
    expect(
      deriveOperationDecision(operation('a', { status, approval })),
    ).toBeNull();
  });
});

describe('selectApprovableOperations', () => {
  it('keeps only approvable operations, in order', () => {
    const operations = [
      operation('a'),
      operation('b', { approval }),
      operation('c', { status: 'applied' }),
      operation('d'),
    ];

    expect(selectApprovableOperations(operations).map((o) => o.key)).toEqual([
      'a',
      'd',
    ]);
  });
});

describe('selectPendingOperations', () => {
  it('also keeps the operations that await apply', () => {
    const operations = [
      operation('a'),
      operation('b', { approval }),
      operation('c', { status: 'applied' }),
    ];

    expect(selectPendingOperations(operations).map((o) => o.key)).toEqual([
      'a',
      'b',
    ]);
  });
});

describe('hasSamePageApprovable', () => {
  it('is true when another approvable operation has the same page id', () => {
    const target = operation('a');
    const other = operation('b', { page: { id: 'page-1', path: '/moved' } });

    expect(hasSamePageApprovable(target, [target, other])).toBe(true);
  });

  it('is false when the only approvable operation is itself', () => {
    const target = operation('a');

    expect(hasSamePageApprovable(target, [target])).toBe(false);
  });

  it('is false when the other operation is on a different page', () => {
    const target = operation('a');
    const other = operation('b', { page: { id: 'page-2', path: '/p1' } });

    expect(hasSamePageApprovable(target, [target, other])).toBe(false);
  });

  it('does not count an operation that awaits apply', () => {
    const target = operation('a');
    const other = operation('b', { approval });

    expect(hasSamePageApprovable(target, [target, other])).toBe(false);
  });

  it('does not count an operation that is not pending', () => {
    const target = operation('a');
    const other = operation('b', { status: 'applied' });

    expect(hasSamePageApprovable(target, [target, other])).toBe(false);
  });

  describe('creates', () => {
    const create = (key: string, path: string, rest = {}): OperationView =>
      operation(key, { type: 'create', page: undefined, path, ...rest });

    it('matches creates by path', () => {
      const target = create('a', '/new');
      const other = create('b', '/new');

      expect(hasSamePageApprovable(target, [target, other])).toBe(true);
    });

    it('does not match creates with different paths', () => {
      const target = create('a', '/new');
      const other = create('b', '/other');

      expect(hasSamePageApprovable(target, [target, other])).toBe(false);
    });

    it('does not match a create to an edit whose page path is the same', () => {
      const target = create('a', '/p1');
      const other = operation('b', { page: { id: 'page-1', path: '/p1' } });

      expect(hasSamePageApprovable(target, [target, other])).toBe(false);
      expect(hasSamePageApprovable(other, [target, other])).toBe(false);
    });

    it('does not match creates that both lack a path', () => {
      const target = create('a', '/x', { path: undefined });
      const other = create('b', '/x', { path: undefined });

      expect(hasSamePageApprovable(target, [target, other])).toBe(false);
    });
  });

  it('does not match non-creates that both lack a page', () => {
    const target = operation('a', { page: undefined });
    const other = operation('b', { page: undefined });

    expect(hasSamePageApprovable(target, [target, other])).toBe(false);
  });
});

describe('selectSwitchablePerPageNotifications', () => {
  const setting = { value: false, isEnabledBySettings: true };
  const open: RequesterProposalState = {
    lifecycle: 'open',
    perPageNotifications: setting,
  };

  it('is the setting for the requester of an open proposal', () => {
    expect(
      selectSwitchablePerPageNotifications(
        { requesterState: open },
        'requester',
      ),
    ).toEqual(setting);
  });

  it.each<{
    name: string;
    requesterState?: RequesterProposalState;
    role: DecisionRole | null;
  }>([
    { name: 'a reviewer', requesterState: open, role: 'reviewer' },
    { name: 'a viewer who may not act', requesterState: open, role: null },
    { name: 'a missing requester state', role: 'requester' },
    {
      name: 'a proposal that is no longer open',
      requesterState: { ...open, lifecycle: 'settled' },
      role: 'requester',
    },
    {
      name: 'a setting turned off by the admin',
      requesterState: {
        ...open,
        perPageNotifications: { value: true, isEnabledBySettings: false },
      },
      role: 'requester',
    },
  ])('is null for $name', ({ requesterState, role }) => {
    expect(
      selectSwitchablePerPageNotifications({ requesterState }, role),
    ).toBeNull();
  });
});
