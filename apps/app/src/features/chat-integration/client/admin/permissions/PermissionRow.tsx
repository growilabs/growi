import { type JSX, useCallback, useId, useState } from 'react';
import {
  COMMAND_TRAITS,
  type CommandName,
  toNativeChannelId,
} from '@growi/chat';
import { useTranslation } from 'next-i18next';

import {
  ChannelPickerModal,
  type PickerChannel,
  useDescribeChannel,
} from '../channel-picker';
import {
  type CommandFormState,
  defaultBehaviorOf,
  type ScopeChoice,
} from './permission-form';

const SCOPE_CHOICES: readonly ScopeChoice[] = [
  'default',
  'all',
  'listed',
  'none',
];

const DEFAULT_LABEL_KEY = {
  allow: 'chat_integration.permissions.scope.default_allow',
  deny: 'chat_integration.permissions.scope.default_deny',
} as const;

const SCOPE_LABEL_KEY = {
  all: 'chat_integration.permissions.scope.all',
  listed: 'chat_integration.permissions.scope.listed',
  none: 'chat_integration.permissions.scope.none',
} as const;

export interface PermissionRowProps {
  readonly commandName: CommandName;
  readonly state: CommandFormState;
  /** Empty when the list could not be read; see `channelListUnavailable`. */
  readonly channels: readonly PickerChannel[];
  /** The reason the channel list could not be read, or `null` when it was; only its presence is used here. */
  readonly channelListUnavailable: string | null;
  readonly onChange: (next: CommandFormState) => void;
}

export const PermissionRow = ({
  commandName,
  state,
  channels,
  channelListUnavailable,
  onChange,
}: PermissionRowProps): JSX.Element => {
  const { t } = useTranslation('admin');
  const describeChannel = useDescribeChannel();
  const baseId = useId();
  const selectId = `${baseId}-scope`;
  const dmId = `${baseId}-dm`;
  const hintId = `${baseId}-unavailable-hint`;
  const [isPickerOpen, setIsPickerOpen] = useState(false);

  const traits = COMMAND_TRAITS[commandName];
  const hasDmFlag = traits.directMessagePolicy === 'separate-flag';
  const isListUnavailable = channelListUnavailable != null;

  const handleScopeChange = useCallback(
    (e: React.ChangeEvent<HTMLSelectElement>) => {
      // The option values are exactly the ScopeChoice members.
      const scope = SCOPE_CHOICES.find((choice) => choice === e.target.value);
      if (scope != null) {
        onChange({ ...state, scope });
      }
    },
    [onChange, state],
  );

  const handleDmChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      onChange({ ...state, allowedInDirectMessage: e.target.checked });
    },
    [onChange, state],
  );

  const handleConfirm = useCallback(
    (selectedIds: readonly string[]) => {
      setIsPickerOpen(false);
      onChange({
        ...state,
        channelIds: selectedIds.map(toNativeChannelId),
      });
    },
    [onChange, state],
  );

  const closePicker = useCallback(() => setIsPickerOpen(false), []);

  const labelOf = (scope: ScopeChoice): string =>
    scope === 'default'
      ? t(DEFAULT_LABEL_KEY[defaultBehaviorOf(commandName)])
      : t(SCOPE_LABEL_KEY[scope]);

  const channelById = new Map(channels.map((c) => [c.channelId, c]));

  const renderChannel = (channelId: string): JSX.Element => {
    const channel = channelById.get(channelId);
    if (channel != null) {
      return <li key={channelId}>{describeChannel(channel)}</li>;
    }
    return (
      <li key={channelId}>
        <span>{channelId}</span>
        {!isListUnavailable && (
          <>
            {' '}
            <span className="badge text-bg-warning">
              {t('chat_integration.channel.not_in_list_mark')}
            </span>
          </>
        )}
      </li>
    );
  };

  return (
    <div
      className="row align-items-center mb-2"
      data-testid="grw-chat-integration-permission-row"
    >
      <div className="col-3">
        <label className="form-label mb-0" htmlFor={selectId}>
          {commandName}
        </label>
      </div>
      <div className="col-4">
        <select
          id={selectId}
          className="form-select"
          value={state.scope}
          onChange={handleScopeChange}
        >
          {SCOPE_CHOICES.map((scope) => (
            <option key={scope} value={scope}>
              {labelOf(scope)}
            </option>
          ))}
        </select>
      </div>
      <div className="col-5">
        {state.scope === 'listed' && (
          <>
            <button
              type="button"
              className="btn btn-outline-secondary btn-sm"
              disabled={isListUnavailable}
              aria-describedby={isListUnavailable ? hintId : undefined}
              onClick={() => setIsPickerOpen(true)}
            >
              {t('chat_integration.permissions.choose_channels')}
            </button>
            {isListUnavailable && (
              <div id={hintId} className="text-danger small mt-1">
                {t('chat_integration.permissions.list_unavailable_hint')}
              </div>
            )}
          </>
        )}
      </div>
      {state.scope === 'listed' && state.channelIds.length > 0 && (
        <div className="col-12 mt-1 ps-4">
          <ul className="list-unstyled small mb-0">
            {state.channelIds.map(renderChannel)}
          </ul>
        </div>
      )}
      {(traits.mayCreatePages || hasDmFlag) && (
        <div className="col-12 mt-1 ps-4">
          {traits.mayCreatePages && (
            <p className="text-muted small mb-1">
              {t('chat_integration.permissions.creates_pages_notice')}
            </p>
          )}
          {hasDmFlag && (
            <div className="form-check">
              <input
                type="checkbox"
                className="form-check-input"
                id={dmId}
                checked={state.allowedInDirectMessage}
                onChange={handleDmChange}
              />
              <label className="form-check-label" htmlFor={dmId}>
                {t('chat_integration.permissions.allow_in_direct_message')}
              </label>
            </div>
          )}
        </div>
      )}
      <ChannelPickerModal
        isOpen={isPickerOpen}
        title={t('chat_integration.permissions.picker_title', {
          command: commandName,
        })}
        channels={channels}
        selectedIds={state.channelIds}
        onConfirm={handleConfirm}
        onCancel={closePicker}
      />
    </div>
  );
};
