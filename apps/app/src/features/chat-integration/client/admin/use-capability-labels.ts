import { useTranslation } from 'next-i18next';

type UseCapabilityLabelsResult = {
  readonly describePlatform: (platform: string) => string;
  readonly describeCapability: (capability: string) => string;
  readonly describeCapabilityLevel: (level: string) => string;
};

export const useCapabilityLabels = (): UseCapabilityLabelsResult => {
  const { t } = useTranslation('admin');

  const platformLabels = new Map<string, () => string>([
    ['slack', () => t('chat_integration.platform.slack')],
    ['discord', () => t('chat_integration.platform.discord')],
    ['teams', () => t('chat_integration.platform.teams')],
    ['mattermost', () => t('chat_integration.platform.mattermost')],
  ]);

  const capabilityLabels = new Map<string, () => string>([
    [
      'ephemeralMessage',
      () => t('chat_integration.capability.ephemeral_message'),
    ],
    ['directMessage', () => t('chat_integration.capability.direct_message')],
    ['slashCommand', () => t('chat_integration.capability.slash_command')],
    ['mention', () => t('chat_integration.capability.mention')],
    ['modal', () => t('chat_integration.capability.modal')],
    [
      'interactiveActions',
      () => t('chat_integration.capability.interactive_actions'),
    ],
    ['card', () => t('chat_integration.capability.card')],
    ['linkPreview', () => t('chat_integration.capability.link_preview')],
    ['fetchMessages', () => t('chat_integration.capability.fetch_messages')],
    ['plainReply', () => t('chat_integration.capability.plain_reply')],
    [
      'agent-answer-in-thread',
      () => t('chat_integration.capability.agent_answer_in_thread'),
    ],
    [
      'agent-continue-conversation',
      () => t('chat_integration.capability.agent_continue_conversation'),
    ],
    [
      'conversation-summary',
      () => t('chat_integration.capability.conversation_summary'),
    ],
    [
      'ephemeral-in-unreplied-thread',
      () => t('chat_integration.capability.ephemeral_in_unreplied_thread'),
    ],
    [
      'free-text-agent-in-direct',
      () => t('chat_integration.capability.free_text_agent_in_direct'),
    ],
  ]);

  const levelLabels = new Map<string, () => string>([
    ['full', () => t('chat_integration.capability_level.full')],
    ['degraded', () => t('chat_integration.capability_level.degraded')],
    ['none', () => t('chat_integration.capability_level.none')],
    ['unverified', () => t('chat_integration.capability_level.unverified')],
  ]);

  return {
    describePlatform: (platform) =>
      platformLabels.get(platform)?.() ?? platform,
    describeCapability: (capability) =>
      capabilityLabels.get(capability)?.() ?? capability,
    describeCapabilityLevel: (level) => levelLabels.get(level)?.() ?? level,
  };
};
