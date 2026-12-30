import {
  COMMAND_NAMES,
  COMMAND_TRAITS,
  type CommandName,
  type CommandTraits,
  toNativeChannelId,
} from '@growi/chat';
import { describe, expect, it } from 'vitest';

import {
  type CommandFormState,
  defaultBehaviorOf,
  isFormDirty,
  normalizeForm,
  type PermissionForm,
  toChannelPermissions,
  toFormState,
} from './permission-form';

const ALL_COMMANDS: readonly CommandName[] = Object.values(COMMAND_NAMES);

// Commands are picked by trait, never by name, so the spec keeps holding when
// the vocabulary grows.
const commandsWhere = (
  predicate: (traits: CommandTraits) => boolean,
): readonly CommandName[] =>
  ALL_COMMANDS.filter((c) => predicate(COMMAND_TRAITS[c]));

const firstCommandWhere = (
  predicate: (traits: CommandTraits) => boolean,
): CommandName => {
  const found = commandsWhere(predicate)[0];
  if (found === undefined) {
    throw new Error('No command in the vocabulary has the required traits');
  }
  return found;
};

const separateDm = (t: CommandTraits): boolean =>
  t.directMessagePolicy === 'separate-flag';

const writeCommand = firstCommandWhere((t) => t.writes);
const readCommand = firstCommandWhere((t) => !t.writes);
const dmFlagCommand = firstCommandWhere(separateDm);
const noDmFlagCommand = firstCommandWhere((t) => !separateDm(t));

const C1 = toNativeChannelId('C0AAA');
const C2 = toNativeChannelId('C0BBB');
const C3 = toNativeChannelId('C0CCC');

const emptyForm = (): PermissionForm => toFormState([]);

const withCommand = (
  form: PermissionForm,
  commandName: CommandName,
  patch: Partial<CommandFormState>,
): PermissionForm => ({
  ...form,
  [commandName]: { ...form[commandName], ...patch },
});

describe('defaultBehaviorOf', () => {
  it('denies every write command and allows every other command, for the whole vocabulary', () => {
    expect(commandsWhere((t) => t.writes).length).toBeGreaterThan(0);
    expect(commandsWhere((t) => !t.writes).length).toBeGreaterThan(0);

    for (const commandName of ALL_COMMANDS) {
      expect(defaultBehaviorOf(commandName)).toBe(
        COMMAND_TRAITS[commandName].writes ? 'deny' : 'allow',
      );
    }
  });
});

describe('toFormState', () => {
  it('shows every command without a saved row as default', () => {
    const form = toFormState([
      { commandName: writeCommand, allowedChannels: 'all' },
    ]);

    for (const commandName of ALL_COMMANDS) {
      if (commandName === writeCommand) continue;
      expect(form[commandName].scope).toBe('default');
      expect(form[commandName].allowedInDirectMessage).toBe(false);
    }
    expect(form[writeCommand].scope).toBe('all');
  });

  it('maps saved rows to all / none / listed with their channel ids and DM flag', () => {
    const form = toFormState([
      { commandName: readCommand, allowedChannels: 'none' },
      {
        commandName: dmFlagCommand,
        allowedChannels: [C1, C2],
        allowedInDirectMessage: true,
      },
    ]);

    expect(form[readCommand].scope).toBe('none');
    expect(form[dmFlagCommand]).toEqual({
      scope: 'listed',
      channelIds: [C1, C2],
      allowedInDirectMessage: true,
    });
  });
});

describe('normalizeForm', () => {
  it('emits no row for a default command', () => {
    expect(normalizeForm(emptyForm())).toEqual([]);
  });

  it('writes a DM-only default command as exactly one row whose channel behavior equals the default', () => {
    const dmCommands = commandsWhere(separateDm);
    expect(dmCommands.length).toBeGreaterThan(0);

    for (const commandName of dmCommands) {
      const form = withCommand(emptyForm(), commandName, {
        allowedInDirectMessage: true,
      });
      const rows = normalizeForm(form);

      expect(rows).toEqual([
        {
          commandName,
          allowedChannels:
            defaultBehaviorOf(commandName) === 'deny' ? 'none' : 'all',
          allowedInDirectMessage: true,
        },
      ]);
    }
  });

  it('emits no row for a default command without a separate DM flag even when its DM box is on', () => {
    const form = withCommand(emptyForm(), noDmFlagCommand, {
      allowedInDirectMessage: true,
    });
    expect(normalizeForm(form)).toEqual([]);
  });

  it('never puts a DM flag on a command without a separate DM flag', () => {
    const form = withCommand(emptyForm(), noDmFlagCommand, {
      scope: 'all',
      allowedInDirectMessage: true,
    });
    expect(normalizeForm(form)).toEqual([
      { commandName: noDmFlagCommand, allowedChannels: 'all' },
    ]);
  });

  it('states the DM flag explicitly, false included, on a non-default row of a separate-flag command', () => {
    const off = withCommand(emptyForm(), dmFlagCommand, {
      scope: 'listed',
      channelIds: [C1],
      allowedInDirectMessage: false,
    });
    const on = withCommand(emptyForm(), dmFlagCommand, {
      scope: 'listed',
      channelIds: [C1],
      allowedInDirectMessage: true,
    });

    expect(normalizeForm(off)).toEqual([
      {
        commandName: dmFlagCommand,
        allowedChannels: [C1],
        allowedInDirectMessage: false,
      },
    ]);
    expect(normalizeForm(on)).toEqual([
      {
        commandName: dmFlagCommand,
        allowedChannels: [C1],
        allowedInDirectMessage: true,
      },
    ]);
  });

  it('writes listed channel ids deduplicated and in a stable order', () => {
    const form = withCommand(emptyForm(), readCommand, {
      scope: 'listed',
      channelIds: [C3, C1, C3, C2],
    });
    expect(normalizeForm(form)).toEqual([
      { commandName: readCommand, allowedChannels: [C1, C2, C3] },
    ]);
  });

  it('drops kept channel ids when the scope is not listed', () => {
    const form = withCommand(emptyForm(), readCommand, {
      scope: 'none',
      channelIds: [C1],
    });
    expect(normalizeForm(form)).toEqual([
      { commandName: readCommand, allowedChannels: 'none' },
    ]);
  });

  it('keeps saved listed ids through a round trip, whatever channels are currently known', () => {
    const unknownToAnyList = toNativeChannelId('C0GONE');
    const saved = [
      { commandName: readCommand, allowedChannels: [C1, unknownToAnyList] },
    ];
    expect(normalizeForm(toFormState(saved))).toEqual([
      { commandName: readCommand, allowedChannels: [C1, unknownToAnyList] },
    ]);
  });
});

describe('toChannelPermissions', () => {
  it('refuses every listed command with no channel, and does not convert', () => {
    const form = withCommand(
      withCommand(emptyForm(), readCommand, {
        scope: 'listed',
        channelIds: [],
      }),
      writeCommand,
      { scope: 'listed', channelIds: [] },
    );

    const result = toChannelPermissions(form);

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors).toHaveLength(2);
    expect(result.errors).toEqual(
      expect.arrayContaining([
        { commandName: readCommand, reason: 'no-channel-selected' },
        { commandName: writeCommand, reason: 'no-channel-selected' },
      ]),
    );
  });

  it('returns the normalized save shape when the form is valid', () => {
    const form = withCommand(emptyForm(), writeCommand, {
      scope: 'listed',
      channelIds: [C2, C1],
    });
    expect(toChannelPermissions(form)).toEqual({
      ok: true,
      channelPermissions: normalizeForm(form),
    });
  });
});

describe('isFormDirty', () => {
  const savedRows = [
    { commandName: readCommand, allowedChannels: [C1, C2] },
    { commandName: writeCommand, allowedChannels: 'all' as const },
  ];

  it('is false for the form built from the saved settings', () => {
    expect(isFormDirty(toFormState(savedRows), toFormState(savedRows))).toBe(
      false,
    );
  });

  it('is true when a change alters what would be saved', () => {
    const saved = toFormState(savedRows);
    expect(
      isFormDirty(saved, withCommand(saved, writeCommand, { scope: 'none' })),
    ).toBe(true);
  });

  it('ignores the order and duplicates of selected channels', () => {
    const saved = toFormState(savedRows);
    const reordered = withCommand(saved, readCommand, {
      channelIds: [C2, C1, C2],
    });
    expect(isFormDirty(saved, reordered)).toBe(false);
  });

  it('is false after changing a selection and reverting it', () => {
    const saved = toFormState(savedRows);
    const changed = withCommand(saved, readCommand, { scope: 'all' });
    expect(isFormDirty(saved, changed)).toBe(true);

    const reverted = withCommand(changed, readCommand, { scope: 'listed' });
    expect(isFormDirty(saved, reverted)).toBe(false);
  });

  it('ignores kept channel ids while the scope is not listed', () => {
    const saved = toFormState(savedRows);
    const keptIds = withCommand(saved, writeCommand, { channelIds: [C3] });
    expect(isFormDirty(saved, keptIds)).toBe(false);
  });

  it('ignores the DM box of a command without a separate DM flag', () => {
    const saved = toFormState(savedRows);
    const toggled = withCommand(saved, noDmFlagCommand, {
      allowedInDirectMessage: !saved[noDmFlagCommand].allowedInDirectMessage,
    });
    expect(isFormDirty(saved, toggled)).toBe(false);
  });

  it('is true when a separate-flag command changes only its DM permission', () => {
    const saved = toFormState(savedRows);
    const toggled = withCommand(saved, dmFlagCommand, {
      allowedInDirectMessage: true,
    });
    expect(isFormDirty(saved, toggled)).toBe(true);
  });

  it('treats a reloaded DM-only row switched back to default with DM on as unchanged', () => {
    const dmOnlyRow = normalizeForm(
      withCommand(emptyForm(), dmFlagCommand, { allowedInDirectMessage: true }),
    );
    const reloaded = toFormState(dmOnlyRow);
    const backToDefault = withCommand(reloaded, dmFlagCommand, {
      scope: 'default',
    });
    // Equal only while the command's default equals the reloaded scope.
    const reloadedScope = reloaded[dmFlagCommand].scope;
    const defaultScope =
      defaultBehaviorOf(dmFlagCommand) === 'deny' ? 'none' : 'all';
    expect(reloadedScope).toBe(defaultScope);
    expect(isFormDirty(reloaded, backToDefault)).toBe(false);
  });

  it('is true for a listed command with no channel against a default saved form', () => {
    const saved = emptyForm();
    const invalid = withCommand(saved, readCommand, {
      scope: 'listed',
      channelIds: [],
    });
    expect(isFormDirty(saved, invalid)).toBe(true);
  });
});
