import {
  COMMAND_NAMES,
  COMMAND_TRAITS,
  type CommandName,
  type NativeChannelId,
  type RelationSettings,
} from '@growi/chat';

type ChannelPermissions = RelationSettings['channelPermissions'];
type ChannelPermissionRow = ChannelPermissions[number];

/** `'default'` is not a wire value: it means "no row for this command". */
export type ScopeChoice = 'default' | 'all' | 'listed' | 'none';
export type DefaultBehavior = 'allow' | 'deny';

export interface CommandFormState {
  readonly scope: ScopeChoice;
  /** Kept while the scope is not 'listed', so switching back loses nothing. */
  readonly channelIds: readonly NativeChannelId[];
  readonly allowedInDirectMessage: boolean;
}
export type PermissionForm = Readonly<Record<CommandName, CommandFormState>>;

export type FormValidationError = {
  readonly commandName: CommandName;
  readonly reason: 'no-channel-selected';
};
export type ConvertResult =
  | { readonly ok: true; readonly channelPermissions: ChannelPermissions }
  | { readonly ok: false; readonly errors: readonly FormValidationError[] };

export const ALL_COMMAND_NAMES: readonly CommandName[] =
  Object.values(COMMAND_NAMES);

/** The `allowedChannels` value that behaves exactly like having no row. */
const ALLOWED_CHANNELS_OF_DEFAULT: Readonly<
  Record<DefaultBehavior, 'all' | 'none'>
> = {
  allow: 'all',
  deny: 'none',
};

const hasSeparateDmFlag = (commandName: CommandName): boolean =>
  COMMAND_TRAITS[commandName].directMessagePolicy === 'separate-flag';

/** A command that writes is denied when nothing is saved; any other is allowed. */
export const defaultBehaviorOf = (commandName: CommandName): DefaultBehavior =>
  COMMAND_TRAITS[commandName].writes ? 'deny' : 'allow';

const toCommandFormState = (
  row: ChannelPermissionRow | undefined,
): CommandFormState => {
  const allowedInDirectMessage = row?.allowedInDirectMessage === true;
  const allowedChannels = row?.allowedChannels;
  if (allowedChannels == null) {
    return { scope: 'default', channelIds: [], allowedInDirectMessage };
  }
  if (allowedChannels === 'all' || allowedChannels === 'none') {
    return { scope: allowedChannels, channelIds: [], allowedInDirectMessage };
  }
  return {
    scope: 'listed',
    channelIds: allowedChannels,
    allowedInDirectMessage,
  };
};

export const toFormState = (saved: ChannelPermissions): PermissionForm => {
  const byCommand = new Map(saved.map((row) => [row.commandName, row]));
  return Object.fromEntries(
    ALL_COMMAND_NAMES.map((commandName) => [
      commandName,
      toCommandFormState(byCommand.get(commandName)),
    ]),
  ) as Record<CommandName, CommandFormState>;
};

const canonicalChannelIds = (
  channelIds: readonly NativeChannelId[],
): NativeChannelId[] => [...new Set(channelIds)].sort();

const allowedChannelsOf = (
  commandName: CommandName,
  state: CommandFormState,
): ChannelPermissionRow['allowedChannels'] | undefined => {
  switch (state.scope) {
    case 'all':
    case 'none':
      return state.scope;
    case 'listed':
      return canonicalChannelIds(state.channelIds);
    case 'default':
      // A DM permission can live only inside a row (see design.md, permission-form).
      return hasSeparateDmFlag(commandName) && state.allowedInDirectMessage
        ? ALLOWED_CHANNELS_OF_DEFAULT[defaultBehaviorOf(commandName)]
        : undefined;
  }
};

const toRow = (
  commandName: CommandName,
  state: CommandFormState,
): ChannelPermissionRow | undefined => {
  const allowedChannels = allowedChannelsOf(commandName, state);
  if (allowedChannels === undefined) {
    return undefined;
  }
  // The server rejects the flag, even `false`, on any other command.
  return hasSeparateDmFlag(commandName)
    ? {
        commandName,
        allowedChannels,
        allowedInDirectMessage: state.allowedInDirectMessage,
      }
    : { commandName, allowedChannels };
};

/** Never fails: the canonical save shape of a form, without validation. */
export const normalizeForm = (form: PermissionForm): ChannelPermissions =>
  ALL_COMMAND_NAMES.flatMap((commandName) => {
    const row = toRow(commandName, form[commandName]);
    return row === undefined ? [] : [row];
  });

const validatePermissionForm = (
  form: PermissionForm,
): readonly FormValidationError[] =>
  ALL_COMMAND_NAMES.filter(
    (commandName) =>
      form[commandName].scope === 'listed' &&
      form[commandName].channelIds.length === 0,
  ).map((commandName) => ({ commandName, reason: 'no-channel-selected' }));

export const toChannelPermissions = (form: PermissionForm): ConvertResult => {
  const errors = validatePermissionForm(form);
  if (errors.length > 0) {
    return { ok: false, errors };
  }
  return { ok: true, channelPermissions: normalizeForm(form) };
};

const sameAllowedChannels = (
  a: ChannelPermissionRow['allowedChannels'],
  b: ChannelPermissionRow['allowedChannels'],
): boolean => {
  if (typeof a === 'string' || typeof b === 'string') {
    return a === b;
  }
  return a.length === b.length && a.every((id, i) => id === b[i]);
};

const sameRow = (a: ChannelPermissionRow, b: ChannelPermissionRow): boolean =>
  a.commandName === b.commandName &&
  a.allowedInDirectMessage === b.allowedInDirectMessage &&
  sameAllowedChannels(a.allowedChannels, b.allowedChannels);

/** "Changed" means "saving would send something other than what is saved". */
export const isFormDirty = (
  saved: PermissionForm,
  current: PermissionForm,
): boolean => {
  const before = normalizeForm(saved);
  const after = normalizeForm(current);
  return (
    before.length !== after.length ||
    before.some((row, i) => !sameRow(row, after[i]))
  );
};
