import { renderHook } from '@testing-library/react';

import { useCapabilityLabels } from './use-capability-labels';

vi.mock('next-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

describe('useCapabilityLabels', () => {
  it.each([
    ['slack', 'chat_integration.platform.slack'],
    ['discord', 'chat_integration.platform.discord'],
    ['teams', 'chat_integration.platform.teams'],
    ['mattermost', 'chat_integration.platform.mattermost'],
  ])('describes the platform %s with its key', (platform, key) => {
    const { result } = renderHook(() => useCapabilityLabels());
    expect(result.current.describePlatform(platform)).toBe(key);
  });

  it.each([
    ['ephemeralMessage', 'chat_integration.capability.ephemeral_message'],
    ['directMessage', 'chat_integration.capability.direct_message'],
    ['slashCommand', 'chat_integration.capability.slash_command'],
    ['mention', 'chat_integration.capability.mention'],
    ['modal', 'chat_integration.capability.modal'],
    ['interactiveActions', 'chat_integration.capability.interactive_actions'],
    ['card', 'chat_integration.capability.card'],
    ['linkPreview', 'chat_integration.capability.link_preview'],
    ['fetchMessages', 'chat_integration.capability.fetch_messages'],
    ['plainReply', 'chat_integration.capability.plain_reply'],
    [
      'agent-answer-in-thread',
      'chat_integration.capability.agent_answer_in_thread',
    ],
    [
      'agent-continue-conversation',
      'chat_integration.capability.agent_continue_conversation',
    ],
    [
      'conversation-summary',
      'chat_integration.capability.conversation_summary',
    ],
    [
      'ephemeral-in-unreplied-thread',
      'chat_integration.capability.ephemeral_in_unreplied_thread',
    ],
    [
      'free-text-agent-in-direct',
      'chat_integration.capability.free_text_agent_in_direct',
    ],
  ])('describes the capability %s with its key', (capability, key) => {
    const { result } = renderHook(() => useCapabilityLabels());
    expect(result.current.describeCapability(capability)).toBe(key);
  });

  it.each([
    ['full', 'chat_integration.capability_level.full'],
    ['degraded', 'chat_integration.capability_level.degraded'],
    ['none', 'chat_integration.capability_level.none'],
    ['unverified', 'chat_integration.capability_level.unverified'],
  ])('describes the level %s with its key', (level, key) => {
    const { result } = renderHook(() => useCapabilityLabels());
    expect(result.current.describeCapabilityLevel(level)).toBe(key);
  });

  it.each([
    'never-seen-before',
    'constructor',
    '',
  ])('returns the received value %j unchanged when unknown', (value) => {
    const { result } = renderHook(() => useCapabilityLabels());
    expect(result.current.describePlatform(value)).toBe(value);
    expect(result.current.describeCapability(value)).toBe(value);
    expect(result.current.describeCapabilityLevel(value)).toBe(value);
  });
});
