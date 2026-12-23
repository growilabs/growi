import type { ReactNode } from 'react';
import { act, renderHook } from '@testing-library/react';
import { Provider } from 'jotai';

import {
  type ChatRequest,
  useChatSidebarActions,
  useChatSidebarStatus,
  usePendingChatRequest,
} from './chat-sidebar';

/**
 * Render both hooks together under a fresh Jotai Provider so each test gets an
 * isolated store (no state leakage between tests). The two hooks share the same
 * store, allowing actions to be observed via the status hook.
 */
const renderChatSidebar = () => {
  return renderHook(
    () => ({
      status: useChatSidebarStatus(),
      actions: useChatSidebarActions(),
      pending: usePendingChatRequest(),
    }),
    {
      wrapper: ({ children }: { children: ReactNode }) => (
        <Provider>{children}</Provider>
      ),
    },
  );
};

describe('chat-sidebar state', () => {
  it('is closed initially', () => {
    const { result } = renderChatSidebar();

    expect(result.current.status.isOpened).toBe(false);
    expect(result.current.status.threadId).toBeUndefined();
  });

  it('openChat() with no args opens the sidebar without any assistant data', () => {
    const { result } = renderChatSidebar();

    act(() => {
      result.current.actions.openChat();
    });

    expect(result.current.status.isOpened).toBe(true);
    expect(result.current.status.threadId).toBeUndefined();
    // assistant-related fields must not exist on the state shape anymore
    expect(result.current.status).not.toHaveProperty('aiAssistantData');
    expect(result.current.status).not.toHaveProperty('isEditorAssistant');
  });

  it('openChat(threadId) opens the sidebar and sets the threadId', () => {
    const { result } = renderChatSidebar();

    act(() => {
      result.current.actions.openChat('thread-123');
    });

    expect(result.current.status.isOpened).toBe(true);
    expect(result.current.status.threadId).toBe('thread-123');
  });

  it('bumps openSeq on every openChat() so back-to-back new chats stay distinct', () => {
    const { result } = renderChatSidebar();

    act(() => {
      result.current.actions.openChat();
    });
    const firstSeq = result.current.status.openSeq;

    act(() => {
      result.current.actions.openChat();
    });
    const secondSeq = result.current.status.openSeq;

    // A new chat carries no threadId; the increasing openSeq is what lets the
    // chat sidebar remount a fresh session instead of reusing the previous one.
    expect(result.current.status.threadId).toBeUndefined();
    expect(secondSeq).toBeGreaterThan(firstSeq);
  });

  it('close() resets the sidebar state', () => {
    const { result } = renderChatSidebar();

    act(() => {
      result.current.actions.openChat('thread-123');
    });
    act(() => {
      result.current.actions.close();
    });

    expect(result.current.status.isOpened).toBe(false);
    expect(result.current.status.threadId).toBeUndefined();
  });

  it('does not expose an openEditor action', () => {
    const { result } = renderChatSidebar();

    expect(result.current.actions).not.toHaveProperty('openEditor');
  });

  describe('openChatAndSend()', () => {
    const request: ChatRequest = {
      text: 'Please redo the changes. Pages: /a',
      body: {
        proposalBase: {
          proposalId: 'p1',
          relation: 'follow-up',
          operationKeys: ['k1'],
        },
      },
    };

    it('opens the thread and leaves the request for that open', () => {
      const { result } = renderChatSidebar();

      act(() => {
        result.current.actions.openChatAndSend('thread-1', request);
      });

      expect(result.current.status.isOpened).toBe(true);
      expect(result.current.status.threadId).toBe('thread-1');
      expect(result.current.pending.pendingRequest).toEqual({
        ...request,
        threadId: 'thread-1',
        openSeq: result.current.status.openSeq,
      });
    });

    it('opens a new chat when no thread is given', () => {
      const { result } = renderChatSidebar();

      act(() => {
        result.current.actions.openChatAndSend(undefined, request);
      });

      expect(result.current.status.threadId).toBeUndefined();
      expect(result.current.pending.pendingRequest?.threadId).toBeUndefined();
      expect(result.current.pending.pendingRequest?.openSeq).toBe(
        result.current.status.openSeq,
      );
    });

    it('drops the request once cleared', () => {
      const { result } = renderChatSidebar();

      act(() => {
        result.current.actions.openChatAndSend('thread-1', request);
      });
      act(() => {
        result.current.pending.clearPendingRequest();
      });

      expect(result.current.pending.pendingRequest).toBeNull();
    });

    it('a later openChat() moves past the open the request belongs to', () => {
      const { result } = renderChatSidebar();

      act(() => {
        result.current.actions.openChatAndSend('thread-1', request);
      });
      act(() => {
        result.current.actions.openChat('thread-1');
      });

      expect(result.current.status.openSeq).not.toBe(
        result.current.pending.pendingRequest?.openSeq,
      );
    });
  });
});
