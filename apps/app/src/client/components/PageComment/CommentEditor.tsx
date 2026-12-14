import type { JSX, ReactNode } from 'react';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
} from 'react';
import dynamic from 'next/dynamic';
import { GlobalCodeMirrorEditorKey, useSetResolvedTheme } from '@growi/editor';
import { CodeMirrorEditorComment } from '@growi/editor/dist/client/components/CodeMirrorEditorComment';
import {
  createMentionCompletionExtension,
  type FetchUsersFn,
  mentionDecorationSettings,
} from '@growi/editor/dist/client/services';
import { useCodeMirrorEditorIsolated } from '@growi/editor/dist/client/stores/codemirror-editor';
import { UserPicture } from '@growi/ui/dist/components';
import { useAtomValue } from 'jotai';
import { useTranslation } from 'next-i18next';
import { TabContent, TabPane } from 'reactstrap';

import { uploadAttachments } from '~/client/services/upload-attachments';
import { apiv3Get } from '~/client/util/apiv3-client';
import { toastError } from '~/client/util/toastr';
import { useCurrentUser } from '~/states/global';
import { useCurrentPagePath } from '~/states/page';
import {
  isSlackConfiguredAtom,
  useAcceptedUploadFileType,
} from '~/states/server-configurations';
import { useIsSlackEnabled } from '~/states/ui/editor';
import { useCommentEditorsDirtyMap } from '~/states/ui/unsaved-warning';
import { useSWRxPageComment } from '~/stores/comment';
import { useEditorSettings, useSWRxSlackChannels } from '~/stores/editor';
import { useNextThemes } from '~/stores-universal/use-next-themes';
import loggerFactory from '~/utils/logger';

import { NotAvailableForGuest } from '../NotAvailableForGuest';
import { NotAvailableIfReadOnlyUserNotAllowedToComment } from '../NotAvailableForReadOnlyUser';
import { CommentPreview } from './CommentPreview';
import { SwitchingButtonGroup } from './SwitchingButtonGroup';

import styles from './CommentEditor.module.scss';

import '../GrowiEditor.vendor-styles.prebuilt';

const _logger = loggerFactory('growi:components:CommentEditor');

const SlackNotification = dynamic(
  () => import('../SlackNotification').then((mod) => mod.SlackNotification),
  { ssr: false },
);

const CommentEditorLayout = ({
  children,
}: {
  children: ReactNode;
}): JSX.Element => {
  return (
    <div className={`${styles['comment-editor-styles']} form`}>
      <div className="comment-form">
        <div className="bg-comment rounded">{children}</div>
      </div>
    </div>
  );
};

type CommentEditorProps = {
  pageId: string;
  replyTo?: string;
  revisionId: string;
  currentCommentId?: string;
  commentBody?: string;
  onCanceled?: () => void;
  onCommented?: () => void;
  /**
   * Overrides how the typed text is persisted. When provided, this is
   * called instead of the default `useSWRxPageComment` post/update path —
   * used by inline-comment replies, which persist through a different
   * endpoint (`InlineCommentService.createReply`) while reusing this same
   * editor UI as-is.
   */
  onSubmit?: (commentText: string) => Promise<unknown>;
};

export const CommentEditor = (props: CommentEditorProps): JSX.Element => {
  const {
    pageId,
    replyTo,
    revisionId,
    currentCommentId,
    commentBody,
    onCanceled,
    onCommented,
    onSubmit,
  } = props;

  const currentUser = useCurrentUser();
  const currentPagePath = useCurrentPagePath();
  const { update: updateComment, post: postComment } =
    useSWRxPageComment(pageId);
  const [isSlackEnabled, setIsSlackEnabled] = useIsSlackEnabled();
  const acceptedUploadFileType = useAcceptedUploadFileType();
  const { data: slackChannelsData } = useSWRxSlackChannels(currentPagePath);
  const isSlackConfigured = useAtomValue(isSlackConfiguredAtom);
  const { data: editorSettings } = useEditorSettings();
  const { markDirty, markClean } = useCommentEditorsDirtyMap();

  const setResolvedTheme = useSetResolvedTheme();
  const { resolvedTheme } = useNextThemes();
  useEffect(() => {
    setResolvedTheme(resolvedTheme);
  }, [resolvedTheme, setResolvedTheme]);

  const editorKey = useMemo(() => {
    if (replyTo != null) {
      return `comment_replyTo_${replyTo}`;
    }
    if (currentCommentId != null) {
      return `comment_edit_${currentCommentId}`;
    }
    return GlobalCodeMirrorEditorKey.COMMENT_NEW;
  }, [currentCommentId, replyTo]);

  const { data: codeMirrorEditor } = useCodeMirrorEditorIsolated(editorKey);

  const [showPreview, setShowPreview] = useState(false);
  const [error, setError] = useState();
  const [slackChannels, setSlackChannels] = useState<string>('');

  const { t } = useTranslation('');

  const handleSelect = useCallback((showPreview: boolean) => {
    setShowPreview(showPreview);
  }, []);

  // DO NOT dependent on slackChannelsData directly: https://github.com/growilabs/growi/pull/7332
  const slackChannelsDataString = slackChannelsData?.toString();
  const initializeSlackEnabled = useCallback(() => {
    setSlackChannels(slackChannelsDataString ?? '');
    setIsSlackEnabled(false);
  }, [setIsSlackEnabled, slackChannelsDataString]);

  useEffect(() => {
    initializeSlackEnabled();
  }, [initializeSlackEnabled]);

  const isSlackEnabledToggleHandler = (isSlackEnabled: boolean) => {
    setIsSlackEnabled(isSlackEnabled);
  };

  const slackChannelsChangedHandler = useCallback((slackChannels: string) => {
    setSlackChannels(slackChannels);
  }, []);

  const initializeEditor = useCallback(() => {
    markClean(editorKey);

    setShowPreview(false);
    setError(undefined);

    initializeSlackEnabled();
  }, [editorKey, markClean, initializeSlackEnabled]);

  const cancelButtonClickedHandler = useCallback(() => {
    initializeEditor();
    onCanceled?.();
  }, [onCanceled, initializeEditor]);

  const postCommentHandler = useCallback(async () => {
    const commentBodyToPost = codeMirrorEditor?.getDocString() ?? '';

    try {
      if (onSubmit != null) {
        await onSubmit(commentBodyToPost);
      } else if (currentCommentId != null) {
        // update current comment
        await updateComment(commentBodyToPost, revisionId, currentCommentId);
      } else {
        // post new comment
        const postCommentArgs = {
          commentForm: {
            comment: commentBodyToPost,
            revisionId,
            replyTo,
          },
          slackNotificationForm: {
            isSlackEnabled,
            slackChannels,
          },
        };
        await postComment(postCommentArgs);
      }

      initializeEditor();

      onCommented?.();

      // Insert empty string as new comment editor is opened after comment
      codeMirrorEditor?.initDoc('');
    } catch (err) {
      const errorMessage =
        err.message || 'An unknown error occured when posting comment';
      setError(errorMessage);
    }
  }, [
    currentCommentId,
    initializeEditor,
    onCommented,
    codeMirrorEditor,
    updateComment,
    revisionId,
    replyTo,
    isSlackEnabled,
    slackChannels,
    postComment,
    onSubmit,
  ]);

  // the upload event handler
  const uploadHandler = useCallback(
    (files: File[]) => {
      uploadAttachments(pageId, files, {
        onUploaded: (attachment) => {
          const fileName = attachment.originalName;

          const prefix = attachment.fileFormat.startsWith('image/')
            ? '!' // use "![fileName](url)" syntax when image
            : '';
          const insertText = `${prefix}[${fileName}](${attachment.filePathProxied})\n`;

          codeMirrorEditor?.insertText(insertText);
        },
        onError: (error) => {
          toastError(error);
        },
      });
    },
    [codeMirrorEditor, pageId],
  );

  const cmProps = useMemo(
    () => ({
      onChange: (value: string) => {
        markDirty(editorKey, value);
      },
    }),
    [editorKey, markDirty],
  );

  const fetchUsers = useCallback<FetchUsersFn>(async (query: string) => {
    try {
      const res = await apiv3Get<{
        paginateResult: { docs: { username: string; name: string }[] };
      }>('/users/', {
        searchText: query,
        sort: 'username',
        sortOrder: 'asc',
        page: 1,
      });
      return (res.data.paginateResult?.docs ?? []).map((user) => ({
        username: user.username,
        name: user.name,
      }));
    } catch {
      return [];
    }
  }, []);

  const mentionExtension = useMemo(
    () => createMentionCompletionExtension(fetchUsers),
    [fetchUsers],
  );

  useEffect(() => {
    return codeMirrorEditor?.appendExtensions?.([mentionDecorationSettings]);
  }, [codeMirrorEditor]);

  useEffect(() => {
    return codeMirrorEditor?.appendExtensions?.(mentionExtension);
  }, [codeMirrorEditor, mentionExtension]);

  // initialize CodeMirrorEditor
  useEffect(() => {
    if (commentBody == null) {
      return;
    }
    codeMirrorEditor?.initDoc(commentBody);
  }, [codeMirrorEditor, commentBody]);

  // set handler to focus
  useLayoutEffect(() => {
    if (showPreview) return;
    codeMirrorEditor?.focus();
  }, [codeMirrorEditor, showPreview]);

  const errorMessage = useMemo(
    () => <span className="text-danger text-end me-2">{error}</span>,
    [error],
  );
  const cancelButton = useMemo(
    () => (
      <button
        type="button"
        className="btn btn-outline-neutral-secondary"
        onClick={cancelButtonClickedHandler}
      >
        {t('Cancel')}
      </button>
    ),
    [cancelButtonClickedHandler, t],
  );
  const submitButton = useMemo(() => {
    return (
      <button
        type="button"
        data-testid="comment-submit-button"
        className="btn btn-primary"
        onClick={postCommentHandler}
      >
        {t('page_comment.comment')}
      </button>
    );
  }, [postCommentHandler, t]);

  return (
    <CommentEditorLayout>
      <div className="px-4 pt-3 pb-1">
        <div className="d-flex justify-content-between align-items-center mb-2">
          <div className="d-flex">
            <UserPicture user={currentUser} noLink noTooltip />
            <p className="ms-2 mb-0">{t('page_comment.add_a_comment')}</p>
          </div>
          <SwitchingButtonGroup
            showPreview={showPreview}
            onSelected={handleSelect}
          />
        </div>
        <TabContent
          activeTab={showPreview ? 'comment_preview' : 'comment_editor'}
        >
          <TabPane tabId="comment_editor">
            <CodeMirrorEditorComment
              editorKey={editorKey}
              acceptedUploadFileType={acceptedUploadFileType}
              onSave={postCommentHandler}
              onUpload={uploadHandler}
              editorSettings={editorSettings}
              cmProps={cmProps}
              enableSelectionBubble
            />
          </TabPane>
          <TabPane tabId="comment_preview">
            <div className="comment-preview-container">
              <CommentPreview
                markdown={codeMirrorEditor?.getDocString() ?? ''}
              />
            </div>
          </TabPane>
        </TabContent>
      </div>

      <div className="comment-submit px-4 pb-3">
        <div className="d-flex">
          <span className="flex-grow-1" />
          <span className="d-none d-sm-inline">
            {errorMessage && errorMessage}
          </span>

          {isSlackConfigured && isSlackEnabled != null && (
            <div className="align-self-center me-md-3">
              <SlackNotification
                isSlackEnabled={isSlackEnabled}
                slackChannels={slackChannels}
                onEnabledFlagChange={isSlackEnabledToggleHandler}
                onChannelChange={slackChannelsChangedHandler}
                id="idForComment"
              />
            </div>
          )}
          <div className="d-none d-sm-block">
            <span className="me-2">{cancelButton}</span>
            <span>{submitButton}</span>
          </div>
        </div>
        <div className="d-block d-sm-none mt-2">
          <div className="d-flex justify-content-end">
            {error && errorMessage}
            <span className="me-2">{cancelButton}</span>
            <span>{submitButton}</span>
          </div>
        </div>
      </div>
    </CommentEditorLayout>
  );
};

export const CommentEditorPre = (props: CommentEditorProps): JSX.Element => {
  const { onCommented, onCanceled, ...rest } = props;

  const currentUser = useCurrentUser();
  const setResolvedTheme = useSetResolvedTheme();
  const { resolvedTheme } = useNextThemes();
  useEffect(() => {
    setResolvedTheme(resolvedTheme);
  }, [resolvedTheme, setResolvedTheme]);

  const [isReadyToUse, setIsReadyToUse] = useState(false);

  const { t } = useTranslation('');

  const render = useCallback((): JSX.Element => {
    return (
      <CommentEditorLayout>
        <NotAvailableForGuest>
          <NotAvailableIfReadOnlyUserNotAllowedToComment>
            <button
              type="button"
              className="btn btn-outline-primary w-100 text-start py-3 d-flex align-items-center"
              onClick={() => setIsReadyToUse(true)}
              data-testid="open-comment-editor-button"
            >
              <UserPicture
                user={currentUser}
                noLink
                noTooltip
                className="me-3"
              />
              <span className="material-symbols-outlined me-1 fs-5">
                add_comment
              </span>
              <small>{t('page_comment.add_a_comment')}...</small>
            </button>
          </NotAvailableIfReadOnlyUserNotAllowedToComment>
        </NotAvailableForGuest>
      </CommentEditorLayout>
    );
  }, [currentUser, t]);

  return isReadyToUse ? (
    <CommentEditor
      onCommented={() => {
        onCommented?.();
        setIsReadyToUse(false);
      }}
      onCanceled={() => {
        onCanceled?.();
        setIsReadyToUse(false);
      }}
      {...rest}
    />
  ) : (
    render()
  );
};
