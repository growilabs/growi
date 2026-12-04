import { type JSX, useCallback, useMemo, useState } from 'react';
import {
  COMMAND_NAMES,
  type CommandName,
  type RelationSettings,
} from '@growi/chat';
import { isErrorV3 } from '@growi/core/dist/models';
import { useTranslation } from 'next-i18next';

import { toastError, toastSuccess, toastWarning } from '~/client/util/toastr';

import { saveSettingsFor } from '../api';
import type { AdminChannelListView, SaveSettingsOutcome } from '../types';
import { useSaveResultMessage } from '../use-save-result-message';
import { PermissionRow } from './PermissionRow';
import {
  type CommandFormState,
  isFormDirty,
  type PermissionForm,
  toChannelPermissions,
  toFormState,
} from './permission-form';

const ALL_COMMAND_NAMES: readonly CommandName[] = Object.values(COMMAND_NAMES);

/** The code of the first `ErrorV3` an `apiv3` call threw, if any. */
const firstErrorCode = (errors: unknown): string | undefined => {
  const first: unknown = Array.isArray(errors) ? errors[0] : undefined;
  return isErrorV3(first) ? first.code : undefined;
};

export interface ChannelPermissionsFormProps {
  readonly relationId: string;
  readonly savedPermissions: RelationSettings['channelPermissions'];
  readonly channelList: AdminChannelListView;
  /** Called after a successful save; resolves once the saved content is reloaded. */
  readonly onSaved: () => Promise<unknown>;
}

export const ChannelPermissionsForm = ({
  relationId,
  savedPermissions,
  channelList,
  onSaved,
}: ChannelPermissionsFormProps): JSX.Element => {
  const { t } = useTranslation('admin');
  const { describeSaved, describeSaveFailure } = useSaveResultMessage();
  // The parent re-keys this form on each saved version, so the baseline is fixed per mount.
  const [savedForm] = useState<PermissionForm>(() =>
    toFormState(savedPermissions),
  );
  const [form, setForm] = useState<PermissionForm>(savedForm);
  const [invalidCommands, setInvalidCommands] = useState<
    ReadonlySet<CommandName>
  >(() => new Set());
  const [isSaving, setIsSaving] = useState(false);

  const isDirty = useMemo(
    () => isFormDirty(savedForm, form),
    [savedForm, form],
  );
  const isListUnavailable = channelList.unavailable != null;
  const rowErrorMessage = isListUnavailable
    ? t('chat_integration.permissions.error.list_unavailable')
    : t('chat_integration.permissions.error.no_channel_selected');

  const handleRowChange = useCallback(
    (commandName: CommandName) => (next: CommandFormState) => {
      setForm((prev) => ({ ...prev, [commandName]: next }));
      setInvalidCommands((prev) =>
        prev.has(commandName)
          ? new Set([...prev].filter((name) => name !== commandName))
          : prev,
      );
    },
    [],
  );

  const reportSaved = useCallback(
    (outcome: SaveSettingsOutcome) => {
      const message = describeSaved(outcome);
      if (outcome.push.ok) {
        toastSuccess(message);
      } else {
        toastWarning(message);
      }
    },
    [describeSaved],
  );

  const handleSubmit = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      const converted = toChannelPermissions(form);
      if (!converted.ok) {
        setInvalidCommands(new Set(converted.errors.map((e) => e.commandName)));
        return;
      }
      setIsSaving(true);
      try {
        const outcome = await saveSettingsFor(
          relationId,
          converted.channelPermissions,
        );
        reportSaved(outcome);
      } catch (err) {
        toastError(describeSaveFailure(firstErrorCode(err)));
        setIsSaving(false);
        return;
      }
      // The save is already committed; a refresh problem must not read as a save failure.
      try {
        await onSaved();
      } catch {
        // The parent owns refresh-error reporting.
      } finally {
        setIsSaving(false);
      }
    },
    [form, relationId, reportSaved, onSaved, describeSaveFailure],
  );

  return (
    <form
      onSubmit={handleSubmit}
      data-testid="grw-chat-integration-permissions-form"
    >
      {ALL_COMMAND_NAMES.map((commandName) => (
        <div
          key={commandName}
          data-testid="grw-chat-integration-permission-item"
        >
          <PermissionRow
            commandName={commandName}
            state={form[commandName]}
            channels={channelList.channels}
            channelListUnavailable={channelList.unavailable}
            onChange={handleRowChange(commandName)}
          />
          {invalidCommands.has(commandName) && (
            <div className="text-danger small mb-2 ps-4" role="alert">
              {rowErrorMessage}
            </div>
          )}
        </div>
      ))}
      <div className="d-flex align-items-center gap-3">
        <button
          type="submit"
          className="btn btn-primary"
          disabled={!isDirty || isSaving}
        >
          {t('chat_integration.permissions.save')}
        </button>
        {isDirty && (
          <span className="text-warning small">
            {t('chat_integration.permissions.unsaved_changes')}
          </span>
        )}
      </div>
    </form>
  );
};
