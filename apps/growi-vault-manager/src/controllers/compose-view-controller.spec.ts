import { VAULT_PLACEMENT_FORMAT_VERSION } from '@growi/core/dist/interfaces/vault';
import { BadRequest, Conflict, ServiceUnavailable } from '@tsed/exceptions';
import type { Logger } from '@tsed/logger';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mock } from 'vitest-mock-extended';

const { mockCompose, mockReadFormatState } = vi.hoisted(() => ({
  mockCompose: vi.fn(),
  mockReadFormatState: vi.fn(),
}));

vi.mock('../services/vault-view-composer.js', () => ({
  compose: mockCompose,
}));

vi.mock('../services/vault-format-gate.js', () => ({
  readFormatState: mockReadFormatState,
}));

import { ComposeViewController } from './compose-view-controller.js';

const USER_ID = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const GROUP_ID = 'bbbbbbbbbbbbbbbbbbbbbbbb';
const RESPONSE = { viewRef: 'user-x-view', commitOid: 'abc' };

describe('ComposeViewController', () => {
  let controller: ComposeViewController;

  beforeEach(() => {
    vi.clearAllMocks();
    mockCompose.mockResolvedValue(RESPONSE);
    mockReadFormatState.mockReturnValue({ kind: 'ready' });
    controller = new ComposeViewController(mock<Logger>());
  });

  describe('reader request', () => {
    it('composes the view from the namespaces the reader may read', async () => {
      const result = await controller.composeView({
        reader: { userId: USER_ID, groupIds: [GROUP_ID] },
        expectedFormatVersion: VAULT_PLACEMENT_FORMAT_VERSION,
      });

      expect(result).toEqual(RESPONSE);
      expect(mockCompose).toHaveBeenCalledWith(USER_ID, [
        'public',
        'restricted-link',
        `group-${GROUP_ID}`,
        `user-${USER_ID}-only-me`,
      ]);
    });

    it('ignores namespaces smuggled into a reader request', async () => {
      await controller.composeView({
        reader: { userId: USER_ID, groupIds: [] },
        expectedFormatVersion: VAULT_PLACEMENT_FORMAT_VERSION,
        namespaces: [`user-${GROUP_ID}-only-me`],
      } as never);

      expect(mockCompose).toHaveBeenCalledWith(USER_ID, [
        'public',
        'restricted-link',
        `user-${USER_ID}-only-me`,
      ]);
    });

    it('does not fall back to legacy fields when the reader is malformed', async () => {
      await expect(
        controller.composeView({
          reader: { userId: 'bad', groupIds: [] },
          userId: USER_ID,
          namespaces: ['public'],
        } as never),
      ).rejects.toBeInstanceOf(BadRequest);
      expect(mockCompose).not.toHaveBeenCalled();
    });

    it('rejects a malformed reader with 400', async () => {
      await expect(
        controller.composeView({
          reader: { userId: 'not-an-id', groupIds: [] },
          expectedFormatVersion: VAULT_PLACEMENT_FORMAT_VERSION,
        }),
      ).rejects.toBeInstanceOf(BadRequest);
      await expect(
        controller.composeView({
          reader: { userId: USER_ID, groupIds: ['../evil'] },
          expectedFormatVersion: VAULT_PLACEMENT_FORMAT_VERSION,
        }),
      ).rejects.toBeInstanceOf(BadRequest);
      expect(mockCompose).not.toHaveBeenCalled();
    });

    it('rejects a request without a numeric expectedFormatVersion with 400', async () => {
      await expect(
        controller.composeView({
          reader: { userId: USER_ID, groupIds: [] },
        } as never),
      ).rejects.toBeInstanceOf(BadRequest);
    });

    it('rejects a different format version with 409', async () => {
      await expect(
        controller.composeView({
          reader: { userId: USER_ID, groupIds: [] },
          expectedFormatVersion: VAULT_PLACEMENT_FORMAT_VERSION + 1,
        }),
      ).rejects.toBeInstanceOf(Conflict);
      expect(mockCompose).not.toHaveBeenCalled();
    });

    it('rejects with 503 while the vault content needs a rebuild', async () => {
      mockReadFormatState.mockReturnValue({
        kind: 'rebuild-required',
        contentFormatVersion: null,
      });

      await expect(
        controller.composeView({
          reader: { userId: USER_ID, groupIds: [] },
          expectedFormatVersion: VAULT_PLACEMENT_FORMAT_VERSION,
        }),
      ).rejects.toBeInstanceOf(ServiceUnavailable);
      expect(mockCompose).not.toHaveBeenCalled();
    });

    it('answers a version mismatch with 409 even while a rebuild is required', async () => {
      mockReadFormatState.mockReturnValue({
        kind: 'rebuild-required',
        contentFormatVersion: null,
      });

      await expect(
        controller.composeView({
          reader: { userId: USER_ID, groupIds: [] },
          expectedFormatVersion: VAULT_PLACEMENT_FORMAT_VERSION + 1,
        }),
      ).rejects.toBeInstanceOf(Conflict);
    });
  });

  describe('legacy request', () => {
    it('still composes from the given namespaces without consulting the gate', async () => {
      mockReadFormatState.mockReturnValue({
        kind: 'rebuild-required',
        contentFormatVersion: null,
      });

      const result = await controller.composeView({
        userId: USER_ID,
        namespaces: ['public'],
      });

      expect(result).toEqual(RESPONSE);
      expect(mockCompose).toHaveBeenCalledWith(USER_ID, ['public']);
    });

    it('rejects an empty userId with 400', async () => {
      await expect(
        controller.composeView({ userId: '', namespaces: ['public'] }),
      ).rejects.toBeInstanceOf(BadRequest);
    });
  });

  it('rejects a body of neither shape with 400', async () => {
    await expect(controller.composeView({} as never)).rejects.toBeInstanceOf(
      BadRequest,
    );
    await expect(controller.composeView(null as never)).rejects.toBeInstanceOf(
      BadRequest,
    );
  });
});
