// ref: https://elements.ai-sdk.dev/examples/chatbot

import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useChat } from '@ai-sdk/react';
import { CopyIcon, RefreshCcwIcon, XIcon } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { v7 as uuid } from 'uuid';

import { scheduleToPut } from '~/client/services/user-ui-settings';
import { Action, Actions } from '~/components/ai-elements/actions';
import {
  Conversation,
  ConversationContent,
  ConversationScrollButton,
} from '~/components/ai-elements/conversation';
import { Loader } from '~/components/ai-elements/loader';
import { Message, MessageContent } from '~/components/ai-elements/message';
import {
  PromptInput,
  PromptInputBody,
  PromptInputFooter,
  type PromptInputMessage,
  PromptInputModelSelect,
  PromptInputModelSelectContent,
  PromptInputModelSelectGroup,
  PromptInputModelSelectItem,
  PromptInputModelSelectLabel,
  PromptInputModelSelectTrigger,
  PromptInputModelSelectValue,
  PromptInputSubmit,
} from '~/components/ai-elements/prompt-input';
import {
  Reasoning,
  ReasoningContent,
  ReasoningTrigger,
} from '~/components/ai-elements/reasoning';
import { Response } from '~/components/ai-elements/response';
import { Button } from '~/components/ui/button';
import { ProposeChangesToolPart } from '~/features/change-proposal-ai/client/chat';
import {
  PageMentionInput,
  type PageMentionInputHandle,
} from '~/features/mastra/client/components/PageMentionInput';
import { getProviderLabel } from '~/features/mastra/interfaces/ai-provider';
import type { CustomUIMessage } from '~/features/mastra/interfaces/chat-message';
import {
  formatModelLabel,
  groupModelsByProvider,
} from '~/features/mastra/utils/model-display';

import {
  useChatSidebarActions,
  useChatSidebarStatus,
  usePendingChatRequest,
} from '../../status/chat-sidebar';
import { useSWRxMessages } from '../../stores/message';
import { useSWRxChatModels } from '../../stores/models';
import { useSWRINFxRecentThreads } from '../../stores/thread';
import { ChatSidebarResizableContainer } from './ChatSidebarResizableContainer';
import {
  createMastraChatTransport,
  resolveChatErrorDetail,
  resolveChatHeaderLabel,
} from './chat-sidebar-helpers';
import { IncompleteResponseNotice } from './IncompleteResponseNotice';
import { PageSources } from './PageSources';
import { extractPageSources } from './page-sources';

export const ChatSidebar = (): JSX.Element => {
  const { t } = useTranslation();

  const [input, setInput] = useState('');

  const chatSidebarStatus = useChatSidebarStatus();
  const { close } = useChatSidebarActions();
  const threadId = chatSidebarStatus.threadId;
  const openSeq = chatSidebarStatus.openSeq;

  // Hand the caret to the prompt input every time the sidebar is opened, so the
  // user can type right away after clicking "New chat" or a recent thread.
  //
  // Keyed on `openSeq` (bumped by every openChat() call), not on mount alone:
  // re-opening the thread that is already displayed keeps the same remount key
  // in `dynamic.tsx`, so no remount happens and a mount-only focus would be
  // skipped.
  //
  // On the mount path this depends on `PageMentionInput` mounting synchronously
  // below us: React flushes child effects before the parent's, so its CodeMirror
  // view already exists when this runs. Should the input ever move behind
  // Suspense or a conditional render, the ref would still be null here and the
  // focus silently skipped (`focus()` no-ops rather than throwing) — keep it
  // eagerly rendered, or move the trigger down to the input itself.
  const promptInputRef = useRef<PageMentionInputHandle>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: openSeq is the trigger, not a value read by the effect
  useEffect(() => {
    promptInputRef.current?.focus();
  }, [openSeq]);

  // Generate a stable thread id for this chat session.
  // For an existing thread, reuse the given id; for a new chat, mint one
  // so every message in the same session targets the same thread on the
  // server (the server creates the thread on first use).
  const [chatThreadId] = useState<string>(() => threadId ?? uuid());

  const { data: savedMessages, mutate: mutateSavedMessages } =
    useSWRxMessages(threadId);
  const swrInfiniteThreads = useSWRINFxRecentThreads();
  const { data: threadPages, mutate: mutateRecentThreads } = swrInfiniteThreads;

  // Available models across every enabled provider + the server-validated
  // initial selection (Req 4.1/4.4/4.5). Each entry carries its owning provider
  // for grouped display, and an opaque cross-provider `key` (the modelKey).
  const { data: chatModels } = useSWRxChatModels();
  const models = chatModels?.models;

  // Live model selection, held as the opaque modelKey. Feature-local state only —
  // no dedicated atom, no SSR hydration (design: read via /mastra/models, write
  // via shared scheduleToPut). The server already rounds an out-of-allowlist /
  // absent saved key to the effective default, so `selectedModelKey` is trusted
  // as-is for the initial value.
  const [modelKey, setModelKey] = useState<string | undefined>(
    () => chatModels?.selectedModelKey,
  );

  // `selectedModelKey` may arrive after the first render (SWR resolves async).
  // Seed the local selection once it lands and the user has not picked yet.
  useEffect(() => {
    if (modelKey == null && chatModels?.selectedModelKey != null) {
      setModelKey(chatModels.selectedModelKey);
    }
  }, [modelKey, chatModels?.selectedModelKey]);

  const handleModelChange = (nextModelKey: string) => {
    setModelKey(nextModelKey);
    // Persist as the user's selection for next visit (debounced DB write, Req
    // 4.4 — unique down to the provider). The shared service owns the debounce +
    // PUT; we only schedule it.
    scheduleToPut({ aiChatSelectedModelKey: nextModelKey });
  };

  // Group the available models by owning provider in fixed slot order, keeping
  // allow-list order within each group and dropping providers that own no model
  // (Req 4.1/4.2). Shares the grouping rule with the admin selector.
  const providerGroups = useMemo(
    () => groupModelsByProvider(models ?? [], (entry) => entry.provider),
    [models],
  );

  // The currently-selected entry, used to render the closed trigger as
  // "provider · modelId" (Req 4.2).
  const selectedEntry = models?.find((entry) => entry.key === modelKey);

  const headerLabel = resolveChatHeaderLabel(
    chatThreadId,
    threadPages?.flatMap((page) => page.threads) ?? [],
    t('ai_sidebar.new_chat'),
  );

  // The transport reads the current modelKey through this ref at request time.
  // `useChat` captures the transport when its internal Chat is created and only
  // re-creates that Chat when the chat `id` changes (NOT when the transport
  // instance changes), so re-creating the transport on a model change would have
  // no effect. A ref lets the (stable) transport always see the live selection.
  const modelKeyRef = useRef(modelKey);
  modelKeyRef.current = modelKey;

  // Stable getter that reads the live selection from the ref on each request.
  const getModelKey = useCallback(() => modelKeyRef.current, []);

  // Stable for the session (chatThreadId is fixed). The factory attaches the
  // threadId and the live modelKey (via the getter) to EVERY request — incl.
  // regenerate(), which sends no per-call body (Critical Issue 1, Req 4.7).
  const transport = useMemo(
    () => createMastraChatTransport(chatThreadId, getModelKey),
    [chatThreadId, getModelKey],
  );

  const {
    messages,
    sendMessage,
    status,
    regenerate,
    setMessages,
    error,
    clearError,
  } = useChat<CustomUIMessage>({
    id: chatThreadId,
    transport,
    // Refresh the thread list after the assistant finishes streaming.
    //
    // The thread itself is persisted by the time the stream closes, but
    // Mastra's auto-generated title (configured via `generateTitle`
    // on the Memory) is written asynchronously and may land slightly later.
    //
    // This is an intentional design choice of Mastra. See:
    //   https://mastra.ai/docs/memory/storage
    //   > Title generation operates asynchronously after the agent
    //   > responds, ensuring it doesn't impact response times.
    //
    // Mastra exposes no event for "title persisted", so poll briefly until
    // the title for the current thread shows up in the list.
    onFinish: async () => {
      const targetId = chatThreadId;
      const maxAttempts = 5;
      const intervalMs = 1000;
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        // biome-ignore lint/performance/noAwaitInLoops: intentionally poll in series with a delay
        const pages = await mutateRecentThreads();
        const thread = pages
          ?.flatMap((p) => p.threads)
          .find((t) => t.id === targetId);
        if (thread?.title) return;
        await new Promise((resolve) => {
          setTimeout(resolve, intervalMs);
        });
      }
    },
  });

  useEffect(() => {
    if (savedMessages == null) return;
    setMessages(savedMessages);
  }, [savedMessages, setMessages]);

  // The input stays editable while the assistant responds so the user can
  // compose the next message, but starting a new request is suppressed until
  // the current one settles: the chat runs one request at a time. This guards
  // the submit button, the keymap's Enter→requestSubmit path (#5) and the
  // requests the change-proposal cards send.
  const isBusy = status === 'submitted' || status === 'streaming';
  const sendWhenIdle = useCallback(
    (
      message: { readonly text: string },
      options?: { readonly body?: object },
    ): Promise<void> =>
      isBusy ? Promise.resolve() : sendMessage(message, options),
    [isBusy, sendMessage],
  );

  // Send the request openChatAndSend left for this open, once, when the chat is
  // idle. For an existing thread, first fetch its saved messages afresh: SWR may
  // hand cached ones on the first render, and a later revalidation would make
  // setMessages replace the sent message. The setMessages effect above is
  // declared first, so it applies the fresh messages before this one sends.
  const { pendingRequest, clearPendingRequest } = usePendingChatRequest();
  const isRequestForThisOpen =
    pendingRequest != null &&
    pendingRequest.openSeq === openSeq &&
    pendingRequest.threadId === threadId;
  const refreshedOpenSeqRef = useRef<number | null>(null);
  const [freshOpenSeq, setFreshOpenSeq] = useState<number | null>(null);
  useEffect(() => {
    if (
      !isRequestForThisOpen ||
      threadId == null ||
      isBusy ||
      refreshedOpenSeqRef.current === openSeq
    ) {
      return;
    }
    refreshedOpenSeqRef.current = openSeq;
    // A failed fetch still ends the wait: the request is sent rather than lost.
    const markFresh = () => setFreshOpenSeq(openSeq);
    mutateSavedMessages().then(markFresh, markFresh);
  }, [isRequestForThisOpen, threadId, isBusy, openSeq, mutateSavedMessages]);

  const isRequestThreadFresh = threadId == null || freshOpenSeq === openSeq;
  const sentOpenSeqRef = useRef<number | null>(null);
  useEffect(() => {
    if (
      pendingRequest == null ||
      !isRequestForThisOpen ||
      !isRequestThreadFresh ||
      isBusy ||
      sentOpenSeqRef.current === pendingRequest.openSeq
    ) {
      return;
    }
    sentOpenSeqRef.current = pendingRequest.openSeq;
    clearPendingRequest();
    sendMessage({ text: pendingRequest.text }, { body: pendingRequest.body });
  }, [
    pendingRequest,
    isRequestForThisOpen,
    isRequestThreadFresh,
    isBusy,
    clearPendingRequest,
    sendMessage,
  ]);

  const handleSubmit = (message: PromptInputMessage) => {
    // Keep the composed text when nothing is sent.
    if (isBusy) {
      return;
    }
    // Nothing to send for an empty (or whitespace-only) message.
    const text = message.text ?? '';
    if (text.trim().length === 0) {
      return;
    }
    // The threadId rides on the transport body (see useChat above), so no
    // per-call body is needed here.
    sendMessage({ text });
    setInput('');
  };

  return (
    <ChatSidebarResizableContainer>
      <div className="tw:max-w-4xl tw:mx-auto tw:py-3 tw:relative tw:size-full">
        <div className="tw:flex tw:flex-col tw:h-full">
          <div className="tw:flex tw:items-center tw:gap-2 tw:shrink-0 tw:px-3 tw:pb-2 tw:border-b tw:border-border">
            <span className="growi-custom-icons fs-4">ai_chat</span>
            <span className="tw:flex-1 tw:font-semibold tw:truncate">
              {headerLabel}
            </span>
            <button
              type="button"
              className="btn btn-ghost tw:p-1"
              aria-label="Close"
              onClick={close}
            >
              <XIcon size={16} />
            </button>
          </div>
          <Conversation className="tw:h-full">
            <ConversationContent>
              {messages.map((message) => (
                <div key={message.id}>
                  {message.role === 'assistant' && (
                    <PageSources sources={extractPageSources(message.parts)} />
                  )}
                  {message.parts.map((part, i) => {
                    switch (part.type) {
                      case 'text':
                        return (
                          <Fragment
                            // biome-ignore lint/suspicious/noArrayIndexKey: the text parts have no stable ID, but the index is sufficient for this static list
                            key={`${message.id}-${i}`}
                          >
                            <Message from={message.role}>
                              <MessageContent variant="flat">
                                <Response
                                  className={
                                    message.role === 'assistant'
                                      ? 'tw-prose'
                                      : undefined
                                  }
                                >
                                  {part.text}
                                </Response>
                              </MessageContent>
                            </Message>
                            {message.role === 'assistant' &&
                              i === messages.length - 1 && (
                                <Actions className="tw:mt-2">
                                  <Action
                                    onClick={() => regenerate()}
                                    label="Retry"
                                  >
                                    <RefreshCcwIcon className="tw:size-3" />
                                  </Action>
                                  <Action
                                    onClick={() =>
                                      navigator.clipboard.writeText(part.text)
                                    }
                                    label="Copy"
                                  >
                                    <CopyIcon className="tw:size-3" />
                                  </Action>
                                </Actions>
                              )}
                          </Fragment>
                        );
                      case 'reasoning':
                        return (
                          <Reasoning
                            // biome-ignore lint/suspicious/noArrayIndexKey: the reasoning parts have no stable ID, but the index is sufficient for this static list
                            key={`${message.id}-${i}`}
                            className="w-full"
                            isStreaming={
                              status === 'streaming' &&
                              i === message.parts.length - 1 &&
                              message.id === messages.at(-1)?.id
                            }
                          >
                            <ReasoningTrigger />
                            <ReasoningContent>{part.text}</ReasoningContent>
                          </Reasoning>
                        );
                      case 'tool-proposeChangesTool':
                        return (
                          <ProposeChangesToolPart
                            key={part.toolCallId}
                            part={part}
                            sendMessage={sendWhenIdle}
                          />
                        );
                      default:
                        return null;
                    }
                  })}
                  {message.role === 'assistant' && (
                    <IncompleteResponseNotice
                      finishReason={message.metadata?.finishReason}
                    />
                  )}
                </div>
              ))}
              {(() => {
                // Keep the spinner up until *some* part of the assistant
                // reply (reasoning trigger or text body) is mounted.
                // `status === 'submitted'` covers the wait before the stream
                // opens; `status === 'streaming'` with an empty assistant
                // message covers the gap between stream open and the first
                // chunk (notable for reasoning models that pause to think
                // before emitting anything).
                if (status !== 'submitted' && status !== 'streaming') {
                  return null;
                }
                const last = messages.at(-1);
                const awaitingFirstPart =
                  last?.role !== 'assistant' || (last.parts?.length ?? 0) === 0;
                return awaitingFirstPart ? <Loader /> : null;
              })()}
              {error != null && (
                <div
                  role="alert"
                  className="tw:my-2 tw:flex tw:flex-col tw:gap-2 tw:rounded-lg tw:border tw:border-destructive/40 tw:bg-destructive/10 tw:p-3 tw:text-sm"
                >
                  <div className="tw:flex tw:items-center tw:justify-between tw:gap-2">
                    <p className="tw:font-medium tw:text-destructive">
                      {t('ai_sidebar.error.title')}
                    </p>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      className="tw:-my-1"
                      aria-label={t('ai_sidebar.error.dismiss')}
                      onClick={() => clearError()}
                    >
                      <XIcon className="tw:size-3.5" />
                    </Button>
                  </div>
                  {(() => {
                    const detail = resolveChatErrorDetail(error);
                    return detail == null ? null : (
                      <p className="tw:break-words tw:text-muted-foreground">
                        {detail}
                      </p>
                    );
                  })()}
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="tw:self-end"
                    onClick={() => regenerate()}
                  >
                    <RefreshCcwIcon className="tw:mr-1 tw:size-3" />
                    {t('ai_sidebar.error.retry')}
                  </Button>
                </div>
              )}
            </ConversationContent>
            <ConversationScrollButton />
          </Conversation>

          <div className="tw:shrink-0 tw:px-6 tw:pt-4">
            <PromptInput
              onSubmit={handleSubmit}
              inputGroupClassName="tw:rounded-xl"
            >
              <PromptInputBody>
                <PageMentionInput
                  ref={promptInputRef}
                  value={input}
                  onChange={setInput}
                  placeholder={t('pageMention.placeholder')}
                />
              </PromptInputBody>
              <PromptInputFooter>
                <PromptInputModelSelect
                  value={modelKey ?? ''}
                  onValueChange={handleModelChange}
                  disabled={models == null}
                >
                  <PromptInputModelSelectTrigger>
                    {/*
                      The grouped items render only the display name, so the
                      default <SelectValue/> would show a bare name — ambiguous
                      when two providers expose a same-named model. Render the
                      selected entry as "Provider · name" instead; fall back to
                      the empty placeholder value before a selection resolves
                      (Req 4.2).
                    */}
                    {selectedEntry != null ? (
                      formatModelLabel(
                        selectedEntry.provider,
                        selectedEntry.displayName,
                      )
                    ) : (
                      <PromptInputModelSelectValue />
                    )}
                  </PromptInputModelSelectTrigger>
                  {/*
                    The Radix Select dropdown is portaled to document.body — a
                    sibling of this position-fixed sidebar in the root stacking
                    context. The vendored content defaults to `tw:z-50`, which
                    sits below the chat sidebar (`.grw-chat-sidebar` =
                    `$zindex-fixed + 2` = 1032), so the menu opens behind the
                    opaque panel and looks empty. Lift it to Bootstrap's popover
                    tier (`$zindex-popover` = 1070) so it paints above the
                    sidebar. (prefix-aware tailwind-merge makes this override the
                    baked-in `tw:z-50`.)

                    `tw:border-border`: the vendored SelectContent uses a bare
                    `tw:border` (width only, no color), so its border falls back to
                    `currentColor` (the dark popover text color) and looks too
                    heavy. Pin it to the theme border token (`--border` =
                    `--bs-border-color`, the light gray used elsewhere in GROWI).
                  */}
                  <PromptInputModelSelectContent className="tw:z-[1070] tw:border-border">
                    {providerGroups.map((group) => (
                      <PromptInputModelSelectGroup key={group.provider}>
                        <PromptInputModelSelectLabel>
                          {getProviderLabel(group.provider)}
                        </PromptInputModelSelectLabel>
                        {group.entries.map((entry) => (
                          <PromptInputModelSelectItem
                            key={entry.key}
                            value={entry.key}
                          >
                            {entry.displayName}
                          </PromptInputModelSelectItem>
                        ))}
                      </PromptInputModelSelectGroup>
                    ))}
                  </PromptInputModelSelectContent>
                </PromptInputModelSelect>
                <PromptInputSubmit
                  disabled={!input && !status}
                  status={status}
                />
              </PromptInputFooter>
            </PromptInput>
            {/* Persistent accuracy disclaimer, placed under the input like
                other AI chat products so it reads as a notice covering the
                whole conversation and never scrolls out of view.
                Spaced with PADDING, not margin: tailwind.css pins `.tw-root p`
                margins to 0 with an UNLAYERED rule that outranks the
                @layer-ed tw: margin utilities, so tw:mt-* can never win on a
                <p> here — tw:pt-* is untouched by that rule. */}
            <p className="tw:pt-2 tw:text-center tw:text-xs tw:text-muted-foreground/60">
              {t('ai_sidebar.accuracy_notice')}
            </p>
          </div>
        </div>
      </div>
    </ChatSidebarResizableContainer>
  );
};
