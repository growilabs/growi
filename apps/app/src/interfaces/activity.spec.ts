import { describe, expect, expectTypeOf, it } from 'vitest';

import type { ReviewChannel } from '~/features/change-proposal/interfaces';

import type {
  AttachmentRemoveSnapshot,
  AttachmentSnapshot,
  ChangeProposalReviewSnapshot,
  CommentReactionSnapshot,
  DefaultSnapshot,
  IActivity,
  ISnapshot,
} from './activity';
import {
  AdminActions,
  AllEssentialActions,
  AllLargeGroupActions,
  AllMediumGroupActions,
  AllSmallGroupActions,
  AllSupportedActions,
  AllSupportedTargetModels,
  AttachmentActions,
  ChangeProposalActions,
  CommentActions,
  isAttachmentAddActivity,
  isAttachmentDownloadActivity,
  isAttachmentReextractActivity,
  isAttachmentRemoveActivity,
  isAuditlogSuggestionField,
  isChangeProposalReviewActivity,
  McpActions,
  MODEL_ATTACHMENT,
  SupportedAction,
  SupportedActionCategory,
  SupportedTargetModel,
} from './activity';

describe('isAuditlogSuggestionField()', () => {
  it('should return true for "username"', () => {
    expect(isAuditlogSuggestionField('username')).toBe(true);
  });

  it('should return false for an unrecognized string', () => {
    expect(isAuditlogSuggestionField('foo')).toBe(false);
  });

  it('should return false for empty string', () => {
    expect(isAuditlogSuggestionField('')).toBe(false);
  });

  it('should return false for null', () => {
    expect(isAuditlogSuggestionField(null)).toBe(false);
  });

  it('should return false for undefined', () => {
    expect(isAuditlogSuggestionField(undefined)).toBe(false);
  });
});

describe('SupportedAction - GROWI Vault resilience constants', () => {
  it('exports ACTION_VAULT_RESILIENCE_BOOTSTRAP_STARTED', () => {
    expect(SupportedAction.ACTION_VAULT_RESILIENCE_BOOTSTRAP_STARTED).toBe(
      'vault.resilience.bootstrap-started',
    );
  });

  it('exports ACTION_VAULT_RESILIENCE_BOOTSTRAP_COMPLETED', () => {
    expect(SupportedAction.ACTION_VAULT_RESILIENCE_BOOTSTRAP_COMPLETED).toBe(
      'vault.resilience.bootstrap-completed',
    );
  });

  it('exports ACTION_VAULT_RESILIENCE_BOOTSTRAP_FAILED', () => {
    expect(SupportedAction.ACTION_VAULT_RESILIENCE_BOOTSTRAP_FAILED).toBe(
      'vault.resilience.bootstrap-failed',
    );
  });

  it('exports ACTION_VAULT_RESILIENCE_COMPLETENESS_CHECK_FAILED', () => {
    expect(
      SupportedAction.ACTION_VAULT_RESILIENCE_COMPLETENESS_CHECK_FAILED,
    ).toBe('vault.resilience.completeness-check-failed');
  });

  it('exports ACTION_VAULT_RESILIENCE_RETRY_SCHEDULED', () => {
    expect(SupportedAction.ACTION_VAULT_RESILIENCE_RETRY_SCHEDULED).toBe(
      'vault.resilience.retry-scheduled',
    );
  });

  it('exports ACTION_VAULT_RESILIENCE_RETRY_FAILED', () => {
    expect(SupportedAction.ACTION_VAULT_RESILIENCE_RETRY_FAILED).toBe(
      'vault.resilience.retry-failed',
    );
  });

  it('exports ACTION_VAULT_RESILIENCE_RETRY_ESCALATED', () => {
    expect(SupportedAction.ACTION_VAULT_RESILIENCE_RETRY_ESCALATED).toBe(
      'vault.resilience.retry-escalated',
    );
  });

  it('exports ACTION_VAULT_RESILIENCE_RETRY_ABORTED', () => {
    expect(SupportedAction.ACTION_VAULT_RESILIENCE_RETRY_ABORTED).toBe(
      'vault.resilience.retry-aborted',
    );
  });

  it('exports ACTION_VAULT_RESILIENCE_FORCE_WARNING_ACTIVE', () => {
    expect(SupportedAction.ACTION_VAULT_RESILIENCE_FORCE_WARNING_ACTIVE).toBe(
      'vault.resilience.force-warning-active',
    );
  });

  it('exports ACTION_VAULT_RESILIENCE_STALE_RUNNING_DETECTED', () => {
    expect(SupportedAction.ACTION_VAULT_RESILIENCE_STALE_RUNNING_DETECTED).toBe(
      'vault.resilience.stale-running-detected',
    );
  });

  it('exports ACTION_VAULT_RESILIENCE_DRIFT_SWEEP_STARTED', () => {
    expect(SupportedAction.ACTION_VAULT_RESILIENCE_DRIFT_SWEEP_STARTED).toBe(
      'vault.resilience.drift-sweep-started',
    );
  });

  it('exports ACTION_VAULT_RESILIENCE_DRIFT_DETECTED', () => {
    expect(SupportedAction.ACTION_VAULT_RESILIENCE_DRIFT_DETECTED).toBe(
      'vault.resilience.drift-detected',
    );
  });

  it('exports ACTION_VAULT_RESILIENCE_DRIFT_REPAIRED', () => {
    expect(SupportedAction.ACTION_VAULT_RESILIENCE_DRIFT_REPAIRED).toBe(
      'vault.resilience.drift-repaired',
    );
  });

  it('exports ACTION_VAULT_RESILIENCE_DRIFT_SWEEP_FAILED', () => {
    expect(SupportedAction.ACTION_VAULT_RESILIENCE_DRIFT_SWEEP_FAILED).toBe(
      'vault.resilience.drift-sweep-failed',
    );
  });

  it('exports ACTION_VAULT_RESILIENCE_DRIFT_SWEEP_OUT_OF_SCOPE', () => {
    expect(
      SupportedAction.ACTION_VAULT_RESILIENCE_DRIFT_SWEEP_OUT_OF_SCOPE,
    ).toBe('vault.resilience.drift-sweep-out-of-scope');
  });

  it('all 15 resilience constants are present in SupportedAction', () => {
    const keys = Object.keys(SupportedAction);
    const resilienceKeys = keys.filter((k) =>
      k.startsWith('ACTION_VAULT_RESILIENCE_'),
    );
    expect(resilienceKeys).toHaveLength(15);
  });
});

describe('SupportedAction - admin AI setting update action', () => {
  it('exports ACTION_ADMIN_AI_SETTING_UPDATE with the expected value', () => {
    expect(SupportedAction.ACTION_ADMIN_AI_SETTING_UPDATE).toBe(
      'ADMIN_AI_SETTING_UPDATE',
    );
  });

  it('includes the AI setting update action in AllSupportedActions', () => {
    expect(AllSupportedActions).toContain('ADMIN_AI_SETTING_UPDATE');
  });
});

describe('SupportedAction - inline comment constants', () => {
  it('exports ACTION_INLINE_COMMENT_CREATE with the expected value', () => {
    expect(SupportedAction.ACTION_INLINE_COMMENT_CREATE).toBe(
      'INLINE_COMMENT_CREATE',
    );
  });

  it('exports ACTION_INLINE_COMMENT_REPLY with the expected value', () => {
    expect(SupportedAction.ACTION_INLINE_COMMENT_REPLY).toBe(
      'INLINE_COMMENT_REPLY',
    );
  });

  it('exports ACTION_INLINE_COMMENT_RESOLVE with the expected value', () => {
    expect(SupportedAction.ACTION_INLINE_COMMENT_RESOLVE).toBe(
      'INLINE_COMMENT_RESOLVE',
    );
  });

  it('exports ACTION_INLINE_COMMENT_UNRESOLVE with the expected value', () => {
    expect(SupportedAction.ACTION_INLINE_COMMENT_UNRESOLVE).toBe(
      'INLINE_COMMENT_UNRESOLVE',
    );
  });

  it('includes all four inline comment actions in AllSupportedActions', () => {
    expect(AllSupportedActions).toContain('INLINE_COMMENT_CREATE');
    expect(AllSupportedActions).toContain('INLINE_COMMENT_REPLY');
    expect(AllSupportedActions).toContain('INLINE_COMMENT_RESOLVE');
    expect(AllSupportedActions).toContain('INLINE_COMMENT_UNRESOLVE');
  });
});

describe('SupportedTargetModel', () => {
  it('includes Attachment and ChangeProposal while preserving the existing models', () => {
    expect(SupportedTargetModel).toEqual({
      MODEL_PAGE: 'Page',
      MODEL_USER: 'User',
      MODEL_PAGE_BULK_EXPORT_JOB: 'PageBulkExportJob',
      MODEL_AUDIT_LOG_BULK_EXPORT_JOB: 'AuditLogBulkExportJob',
      MODEL_ATTACHMENT: 'Attachment',
      MODEL_CHANGE_PROPOSAL: 'ChangeProposal',
    });
  });

  it('exports MODEL_ATTACHMENT as the Attachment model literal', () => {
    expect(MODEL_ATTACHMENT).toBe('Attachment');
  });
});

describe('isAttachmentRemoveActivity', () => {
  it('narrows an ATTACHMENT_REMOVE activity so attachment fields are readable', () => {
    const activity: Pick<IActivity, 'action' | 'snapshot'> = {
      action: SupportedAction.ACTION_ATTACHMENT_REMOVE,
      snapshot: {
        username: 'alice',
        originalName: 'diagram.png',
        pagePath: '/Sandbox',
        pageId: '65a000000000000000000001',
        fileSize: 4096,
      },
    };

    if (isAttachmentRemoveActivity(activity)) {
      // Compile-time proof: attachment-specific fields are accessible after narrowing
      expectTypeOf(activity.snapshot?.originalName).toEqualTypeOf<
        string | undefined
      >();
      expectTypeOf(activity.snapshot?.fileSize).toEqualTypeOf<
        number | undefined
      >();

      expect(activity.snapshot?.username).toBe('alice');
      expect(activity.snapshot?.originalName).toBe('diagram.png');
      expect(activity.snapshot?.pagePath).toBe('/Sandbox');
      expect(activity.snapshot?.pageId).toBe('65a000000000000000000001');
      expect(activity.snapshot?.fileSize).toBe(4096);
    } else {
      expect.unreachable('guard must accept ACTION_ATTACHMENT_REMOVE');
    }
  });

  it('accepts an ATTACHMENT_REMOVE activity without snapshot (action is the sole discriminant)', () => {
    const activity: Pick<IActivity, 'action' | 'snapshot'> = {
      action: SupportedAction.ACTION_ATTACHMENT_REMOVE,
    };

    expect(isAttachmentRemoveActivity(activity)).toBe(true);
  });

  it('rejects the neighboring ATTACHMENT_ADD action', () => {
    const activity: Pick<IActivity, 'action' | 'snapshot'> = {
      action: SupportedAction.ACTION_ATTACHMENT_ADD,
      snapshot: { username: 'alice' },
    };

    expect(isAttachmentRemoveActivity(activity)).toBe(false);
  });

  it('rejects other actions even when the snapshot carries attachment-shaped fields', () => {
    // The union is not correlated with action at construction time,
    // so this object is representable; the guard must still say no.
    const activity: Pick<IActivity, 'action' | 'snapshot'> = {
      action: SupportedAction.ACTION_PAGE_UPDATE,
      snapshot: { username: 'alice', originalName: 'stale.png' },
    };

    expect(isAttachmentRemoveActivity(activity)).toBe(false);
  });
});

describe('isAttachmentAddActivity', () => {
  it('narrows an ATTACHMENT_ADD activity so attachment fields are readable', () => {
    const activity: Pick<IActivity, 'action' | 'snapshot'> = {
      action: SupportedAction.ACTION_ATTACHMENT_ADD,
      snapshot: {
        username: 'alice',
        originalName: 'diagram.png',
        pagePath: '/Sandbox',
        pageId: '65a000000000000000000001',
        fileSize: 4096,
      },
    };

    if (isAttachmentAddActivity(activity)) {
      // Compile-time proof: attachment-specific fields are accessible after narrowing
      expectTypeOf(activity.snapshot?.originalName).toEqualTypeOf<
        string | undefined
      >();
      expectTypeOf(activity.snapshot?.fileSize).toEqualTypeOf<
        number | undefined
      >();

      expect(activity.snapshot?.username).toBe('alice');
      expect(activity.snapshot?.originalName).toBe('diagram.png');
      expect(activity.snapshot?.pagePath).toBe('/Sandbox');
      expect(activity.snapshot?.pageId).toBe('65a000000000000000000001');
      expect(activity.snapshot?.fileSize).toBe(4096);
    } else {
      expect.unreachable('guard must accept ACTION_ATTACHMENT_ADD');
    }
  });

  it('accepts a legacy username-only snapshot recorded before this increment', () => {
    // Pre-increment ADD records carry the catch-all { username? } shape;
    // they must pass through the guard without a type error (req 5.4).
    const activity: Pick<IActivity, 'action' | 'snapshot'> = {
      action: SupportedAction.ACTION_ATTACHMENT_ADD,
      snapshot: { username: 'alice' },
    };

    if (isAttachmentAddActivity(activity)) {
      expect(activity.snapshot?.username).toBe('alice');
      expect(activity.snapshot?.originalName).toBeUndefined();
    } else {
      expect.unreachable('guard must accept a legacy username-only snapshot');
    }
  });

  it('accepts an ATTACHMENT_ADD activity without snapshot (action is the sole discriminant)', () => {
    const activity: Pick<IActivity, 'action' | 'snapshot'> = {
      action: SupportedAction.ACTION_ATTACHMENT_ADD,
    };

    expect(isAttachmentAddActivity(activity)).toBe(true);
  });

  it('rejects the sibling attachment actions (REMOVE / DOWNLOAD)', () => {
    const remove: Pick<IActivity, 'action' | 'snapshot'> = {
      action: SupportedAction.ACTION_ATTACHMENT_REMOVE,
      snapshot: { username: 'alice' },
    };
    const download: Pick<IActivity, 'action' | 'snapshot'> = {
      action: SupportedAction.ACTION_ATTACHMENT_DOWNLOAD,
      snapshot: { username: 'alice' },
    };

    expect(isAttachmentAddActivity(remove)).toBe(false);
    expect(isAttachmentAddActivity(download)).toBe(false);
  });

  it('rejects non-attachment actions even when the snapshot carries attachment-shaped fields', () => {
    const activity: Pick<IActivity, 'action' | 'snapshot'> = {
      action: SupportedAction.ACTION_PAGE_UPDATE,
      snapshot: { username: 'alice', originalName: 'stale.png' },
    };

    expect(isAttachmentAddActivity(activity)).toBe(false);
  });
});

describe('isAttachmentDownloadActivity', () => {
  it('narrows an ATTACHMENT_DOWNLOAD activity so attachment fields are readable', () => {
    const activity: Pick<IActivity, 'action' | 'snapshot'> = {
      action: SupportedAction.ACTION_ATTACHMENT_DOWNLOAD,
      snapshot: {
        username: 'alice',
        originalName: 'report.pdf',
        pagePath: '/Reports',
        pageId: '65a000000000000000000003',
        fileSize: 8192,
      },
    };

    if (isAttachmentDownloadActivity(activity)) {
      // Compile-time proof: attachment-specific fields are accessible after narrowing
      expectTypeOf(activity.snapshot?.originalName).toEqualTypeOf<
        string | undefined
      >();
      expectTypeOf(activity.snapshot?.fileSize).toEqualTypeOf<
        number | undefined
      >();

      expect(activity.snapshot?.username).toBe('alice');
      expect(activity.snapshot?.originalName).toBe('report.pdf');
      expect(activity.snapshot?.pagePath).toBe('/Reports');
      expect(activity.snapshot?.pageId).toBe('65a000000000000000000003');
      expect(activity.snapshot?.fileSize).toBe(8192);
    } else {
      expect.unreachable('guard must accept ACTION_ATTACHMENT_DOWNLOAD');
    }
  });

  it('accepts a guest download whose snapshot omits username (all fields optional)', () => {
    // Guest (anonymous) downloads have no req.user, so username may be absent (req 5.3).
    const activity: Pick<IActivity, 'action' | 'snapshot'> = {
      action: SupportedAction.ACTION_ATTACHMENT_DOWNLOAD,
      snapshot: { originalName: 'report.pdf', fileSize: 8192 },
    };

    if (isAttachmentDownloadActivity(activity)) {
      expect(activity.snapshot?.username).toBeUndefined();
      expect(activity.snapshot?.originalName).toBe('report.pdf');
    } else {
      expect.unreachable('guard must accept a username-less snapshot');
    }
  });

  it('accepts an ATTACHMENT_DOWNLOAD activity without snapshot (action is the sole discriminant)', () => {
    const activity: Pick<IActivity, 'action' | 'snapshot'> = {
      action: SupportedAction.ACTION_ATTACHMENT_DOWNLOAD,
    };

    expect(isAttachmentDownloadActivity(activity)).toBe(true);
  });

  it('rejects the sibling attachment actions (ADD / REMOVE)', () => {
    const add: Pick<IActivity, 'action' | 'snapshot'> = {
      action: SupportedAction.ACTION_ATTACHMENT_ADD,
      snapshot: { username: 'alice' },
    };
    const remove: Pick<IActivity, 'action' | 'snapshot'> = {
      action: SupportedAction.ACTION_ATTACHMENT_REMOVE,
      snapshot: { username: 'alice' },
    };

    expect(isAttachmentDownloadActivity(add)).toBe(false);
    expect(isAttachmentDownloadActivity(remove)).toBe(false);
  });

  it('rejects non-attachment actions even when the snapshot carries attachment-shaped fields', () => {
    const activity: Pick<IActivity, 'action' | 'snapshot'> = {
      action: SupportedAction.ACTION_PAGE_UPDATE,
      snapshot: { username: 'alice', originalName: 'stale.png' },
    };

    expect(isAttachmentDownloadActivity(activity)).toBe(false);
  });
});

describe('isAttachmentReextractActivity', () => {
  it('accepts only ATTACHMENT_REEXTRACT, which is an attachment action in the medium group', () => {
    const of = (action: IActivity['action']) => ({ action });

    expect(
      isAttachmentReextractActivity(
        of(SupportedAction.ACTION_ATTACHMENT_REEXTRACT),
      ),
    ).toBe(true);
    for (const action of [
      SupportedAction.ACTION_ATTACHMENT_ADD,
      SupportedAction.ACTION_ATTACHMENT_REMOVE,
      SupportedAction.ACTION_ATTACHMENT_DOWNLOAD,
    ]) {
      expect(isAttachmentReextractActivity(of(action))).toBe(false);
    }
    expect(AttachmentActions).toContain('ATTACHMENT_REEXTRACT');
    expect(AllMediumGroupActions).toContain('ATTACHMENT_REEXTRACT');
  });
});

describe('attachment guards coexistence', () => {
  it('matches each attachment action with exactly its own guard', () => {
    const add: Pick<IActivity, 'action' | 'snapshot'> = {
      action: SupportedAction.ACTION_ATTACHMENT_ADD,
    };
    const remove: Pick<IActivity, 'action' | 'snapshot'> = {
      action: SupportedAction.ACTION_ATTACHMENT_REMOVE,
    };
    const download: Pick<IActivity, 'action' | 'snapshot'> = {
      action: SupportedAction.ACTION_ATTACHMENT_DOWNLOAD,
    };

    expect(isAttachmentAddActivity(add)).toBe(true);
    expect(isAttachmentRemoveActivity(add)).toBe(false);
    expect(isAttachmentDownloadActivity(add)).toBe(false);

    expect(isAttachmentAddActivity(remove)).toBe(false);
    expect(isAttachmentRemoveActivity(remove)).toBe(true);
    expect(isAttachmentDownloadActivity(remove)).toBe(false);

    expect(isAttachmentAddActivity(download)).toBe(false);
    expect(isAttachmentRemoveActivity(download)).toBe(false);
    expect(isAttachmentDownloadActivity(download)).toBe(true);
  });
});

describe('AttachmentSnapshot canonical type', () => {
  it('keeps AttachmentRemoveSnapshot as an alias of the canonical type (backward compat)', () => {
    expectTypeOf<AttachmentRemoveSnapshot>().toEqualTypeOf<AttachmentSnapshot>();
  });

  it('keeps every field optional so partial capture stays representable (graceful degradation)', () => {
    expectTypeOf<AttachmentSnapshot>().toEqualTypeOf<{
      username?: string;
      originalName?: string;
      pagePath?: string;
      pageId?: string;
      fileSize?: number;
    }>();

    // An entirely empty snapshot is a valid value of the canonical type
    const empty: AttachmentSnapshot = {};
    expect(empty).toEqual({});
  });

  it('remains a member of the ISnapshot union without extra fields', () => {
    const snapshot: AttachmentSnapshot = {
      originalName: 'photo.jpg',
      fileSize: 123,
    };
    const asUnion: ISnapshot = snapshot;

    expect(asUnion).toBe(snapshot);
  });
});

describe('ISnapshot union', () => {
  it('keeps username readable on both variants without narrowing (backward compat)', () => {
    const defaultSnapshot: ISnapshot = { username: 'alice' };
    const attachmentSnapshot: ISnapshot = {
      username: 'bob',
      originalName: 'photo.jpg',
      pagePath: '/album',
      pageId: '65a000000000000000000002',
      fileSize: 123,
    };

    // Reading `.username` on the unnarrowed union must compile for both variants
    expect(defaultSnapshot.username).toBe('alice');
    expect(attachmentSnapshot.username).toBe('bob');
  });

  it('treats the catch-all variant as the existing { username?: string } shape', () => {
    expectTypeOf<DefaultSnapshot>().toEqualTypeOf<{ username?: string }>();
  });

  it('does not expose attachment-specific fields on the unnarrowed union', () => {
    expectTypeOf<ISnapshot>().not.toHaveProperty('originalName');
    expectTypeOf<ISnapshot>().not.toHaveProperty('pagePath');
    expectTypeOf<ISnapshot>().not.toHaveProperty('pageId');
    expectTypeOf<ISnapshot>().not.toHaveProperty('fileSize');
  });

  it('types fileSize as a number on the attachment variant', () => {
    expectTypeOf<AttachmentRemoveSnapshot['fileSize']>().toEqualTypeOf<
      number | undefined
    >();
  });
});

describe('comment reaction actions', () => {
  const reactionActions = [
    SupportedAction.ACTION_COMMENT_REACTION_ADD,
    SupportedAction.ACTION_COMMENT_REACTION_REMOVE,
  ];

  it('defines the two action values', () => {
    expect(reactionActions).toEqual([
      'COMMENT_REACTION_ADD',
      'COMMENT_REACTION_REMOVE',
    ]);
  });

  it('records them in the same audit levels as the other comment operations (Medium and Large, not Small)', () => {
    for (const action of reactionActions) {
      expect(AllSupportedActions).toContain(action);
      expect(AllMediumGroupActions).toContain(action);
      expect(AllLargeGroupActions).toContain(action);
      expect(AllSmallGroupActions).not.toContain(action);
    }
  });

  it('does not make them notification targets', () => {
    for (const action of reactionActions) {
      expect(AllEssentialActions).not.toContain(action);
    }
  });

  it('lists them under the audit log "comment" category', () => {
    expect(CommentActions).toEqual(expect.arrayContaining(reactionActions));
  });
});

describe('CommentReactionSnapshot', () => {
  it('carries a required emoji next to the optional username', () => {
    expectTypeOf<CommentReactionSnapshot['emoji']>().toEqualTypeOf<string>();
    expectTypeOf<CommentReactionSnapshot['username']>().toEqualTypeOf<
      string | undefined
    >();
  });

  it('is a member of the ISnapshot union', () => {
    const snapshot: CommentReactionSnapshot = {
      username: 'alice',
      emoji: 'thumbsup',
    };
    const asUnion: ISnapshot = snapshot;

    expect(asUnion).toBe(snapshot);
  });
});

describe('Change Proposal activity declarations', () => {
  const newActions = [
    'CHANGE_PROPOSAL_CREATE',
    'CHANGE_PROPOSAL_APPLY',
    'CHANGE_PROPOSAL_REVERT',
    'ADMIN_CHANGE_PROPOSAL_SETTINGS_UPDATE',
  ];

  it('declares the four actions with their literal values', () => {
    expect(SupportedAction.ACTION_CHANGE_PROPOSAL_CREATE).toBe(
      'CHANGE_PROPOSAL_CREATE',
    );
    expect(SupportedAction.ACTION_CHANGE_PROPOSAL_APPLY).toBe(
      'CHANGE_PROPOSAL_APPLY',
    );
    expect(SupportedAction.ACTION_CHANGE_PROPOSAL_REVERT).toBe(
      'CHANGE_PROPOSAL_REVERT',
    );
    expect(SupportedAction.ACTION_ADMIN_CHANGE_PROPOSAL_SETTINGS_UPDATE).toBe(
      'ADMIN_CHANGE_PROPOSAL_SETTINGS_UPDATE',
    );
    expect(AllSupportedActions).toEqual(expect.arrayContaining(newActions));
  });

  it('accepts ChangeProposal as a target model', () => {
    expect(AllSupportedTargetModels).toContain('ChangeProposal');
  });

  it('always records APPLY and REVERT regardless of audit log settings', () => {
    expect(AllEssentialActions).toContain('CHANGE_PROPOSAL_APPLY');
    expect(AllEssentialActions).toContain('CHANGE_PROPOSAL_REVERT');
  });

  it('declares REVERT_REQUEST, always records it, and lists it in the filter groups and the Change Proposal category', () => {
    expect(SupportedAction.ACTION_CHANGE_PROPOSAL_REVERT_REQUEST).toBe(
      'CHANGE_PROPOSAL_REVERT_REQUEST',
    );
    expect(AllSupportedActions).toContain('CHANGE_PROPOSAL_REVERT_REQUEST');
    expect(AllEssentialActions).toContain('CHANGE_PROPOSAL_REVERT_REQUEST');
    expect(AllMediumGroupActions).toContain('CHANGE_PROPOSAL_REVERT_REQUEST');
    expect(AllLargeGroupActions).toContain('CHANGE_PROPOSAL_REVERT_REQUEST');
    expect(ChangeProposalActions).toContain('CHANGE_PROPOSAL_REVERT_REQUEST');
    expect(AdminActions).not.toContain('CHANGE_PROPOSAL_REVERT_REQUEST');
  });

  it('also lists APPLY and REVERT in the Medium and Large groups so the audit log filter shows them', () => {
    for (const action of ['CHANGE_PROPOSAL_APPLY', 'CHANGE_PROPOSAL_REVERT']) {
      expect(AllEssentialActions).toContain(action);
      expect(AllMediumGroupActions).toContain(action);
      expect(AllLargeGroupActions).toContain(action);
    }
  });

  it('leaves CREATE governed by the audit log group settings', () => {
    expect(AllEssentialActions).not.toContain('CHANGE_PROPOSAL_CREATE');
    expect(AllSmallGroupActions).not.toContain('CHANGE_PROPOSAL_CREATE');
    expect(AllMediumGroupActions).toContain('CHANGE_PROPOSAL_CREATE');
    expect(AllLargeGroupActions).toContain('CHANGE_PROPOSAL_CREATE');
  });

  it('records the admin settings update only in the Large group', () => {
    expect(AllMediumGroupActions).not.toContain(
      'ADMIN_CHANGE_PROPOSAL_SETTINGS_UPDATE',
    );
    expect(AllLargeGroupActions).toContain(
      'ADMIN_CHANGE_PROPOSAL_SETTINGS_UPDATE',
    );
  });

  it('groups the CHANGE_PROPOSAL_ actions into their own category without capturing the admin action', () => {
    expect([...ChangeProposalActions].sort()).toEqual([
      'CHANGE_PROPOSAL_ABSTAIN',
      'CHANGE_PROPOSAL_APPLY',
      'CHANGE_PROPOSAL_APPROVE',
      'CHANGE_PROPOSAL_CREATE',
      'CHANGE_PROPOSAL_REJECT',
      'CHANGE_PROPOSAL_REVERT',
      'CHANGE_PROPOSAL_REVERT_REQUEST',
      'CHANGE_PROPOSAL_REVIEWER_ADD',
      'CHANGE_PROPOSAL_REVIEWER_REMOVE',
    ]);
  });

  it('keeps the admin settings action in the Admin category', () => {
    expect(AdminActions).toContain('ADMIN_CHANGE_PROPOSAL_SETTINGS_UPDATE');
  });
});

describe('Change Proposal review activity declarations', () => {
  const reviewActions = [
    'CHANGE_PROPOSAL_APPROVE',
    'CHANGE_PROPOSAL_REJECT',
    'CHANGE_PROPOSAL_ABSTAIN',
    'CHANGE_PROPOSAL_REVIEWER_ADD',
    'CHANGE_PROPOSAL_REVIEWER_REMOVE',
  ];

  it('Req 20.8/20.10 — declares the five review actions with their literal values', () => {
    expect(SupportedAction.ACTION_CHANGE_PROPOSAL_APPROVE).toBe(
      'CHANGE_PROPOSAL_APPROVE',
    );
    expect(SupportedAction.ACTION_CHANGE_PROPOSAL_REJECT).toBe(
      'CHANGE_PROPOSAL_REJECT',
    );
    expect(SupportedAction.ACTION_CHANGE_PROPOSAL_ABSTAIN).toBe(
      'CHANGE_PROPOSAL_ABSTAIN',
    );
    expect(SupportedAction.ACTION_CHANGE_PROPOSAL_REVIEWER_ADD).toBe(
      'CHANGE_PROPOSAL_REVIEWER_ADD',
    );
    expect(SupportedAction.ACTION_CHANGE_PROPOSAL_REVIEWER_REMOVE).toBe(
      'CHANGE_PROPOSAL_REVIEWER_REMOVE',
    );
  });

  it('Req 20.8/20.10 — records the review actions regardless of audit log settings and lists them in the audit log groups', () => {
    for (const action of reviewActions) {
      expect(AllEssentialActions).toContain(action);
      expect(AllMediumGroupActions).toContain(action);
      expect(AllLargeGroupActions).toContain(action);
      expect(AllSmallGroupActions).not.toContain(action);
    }
  });
});

describe('isChangeProposalReviewActivity', () => {
  it('Req 20.8 — narrows a review activity so reviewChannel is readable', () => {
    const activity: Pick<IActivity, 'action' | 'snapshot'> = {
      action: SupportedAction.ACTION_CHANGE_PROPOSAL_APPROVE,
      snapshot: { username: 'alice', reviewChannel: 'api' },
    };

    if (!isChangeProposalReviewActivity(activity)) {
      expect.unreachable('an APPROVE activity must match the guard');
    }
    // Reading reviewChannel only compiles after narrowing
    expect(activity.snapshot?.reviewChannel).toBe('api');
    expect(activity.snapshot?.username).toBe('alice');
  });

  it('Req 20.8/20.10 — matches every one of the five review actions', () => {
    for (const action of [
      SupportedAction.ACTION_CHANGE_PROPOSAL_APPROVE,
      SupportedAction.ACTION_CHANGE_PROPOSAL_REJECT,
      SupportedAction.ACTION_CHANGE_PROPOSAL_ABSTAIN,
      SupportedAction.ACTION_CHANGE_PROPOSAL_REVIEWER_ADD,
      SupportedAction.ACTION_CHANGE_PROPOSAL_REVIEWER_REMOVE,
    ]) {
      expect(isChangeProposalReviewActivity({ action })).toBe(true);
    }
  });

  it('rejects the other change proposal actions', () => {
    for (const action of [
      SupportedAction.ACTION_CHANGE_PROPOSAL_CREATE,
      SupportedAction.ACTION_CHANGE_PROPOSAL_APPLY,
      SupportedAction.ACTION_CHANGE_PROPOSAL_REVERT,
    ]) {
      expect(isChangeProposalReviewActivity({ action })).toBe(false);
    }
  });

  it('rejects other actions even when the snapshot carries a reviewChannel-shaped field', () => {
    const activity: Pick<IActivity, 'action' | 'snapshot'> = {
      action: SupportedAction.ACTION_ATTACHMENT_REMOVE,
      snapshot: { username: 'alice', reviewChannel: 'ui' },
    };

    expect(isChangeProposalReviewActivity(activity)).toBe(false);
  });
});

describe('ChangeProposalReviewSnapshot type', () => {
  it('Req 20.8 — carries an optional username and an optional review channel', () => {
    expectTypeOf<ChangeProposalReviewSnapshot>().toEqualTypeOf<{
      username?: string;
      reviewChannel?: ReviewChannel;
    }>();
  });

  it('is a member of the ISnapshot union without exposing reviewChannel on the unnarrowed union', () => {
    const snapshot: ChangeProposalReviewSnapshot = { reviewChannel: 'ai-tool' };
    const asUnion: ISnapshot = snapshot;

    expect(asUnion).toBe(snapshot);
    expectTypeOf<ISnapshot>().not.toHaveProperty('reviewChannel');
  });
});

describe('attachment search settings activity declaration', () => {
  it('records the admin update only in the Large group, in the Admin category', () => {
    expect(SupportedAction.ACTION_ADMIN_ATTACHMENT_SEARCH_SETTINGS_UPDATE).toBe(
      'ADMIN_ATTACHMENT_SEARCH_SETTINGS_UPDATE',
    );
    expect(AllMediumGroupActions).not.toContain(
      'ADMIN_ATTACHMENT_SEARCH_SETTINGS_UPDATE',
    );
    expect(AllLargeGroupActions).toContain(
      'ADMIN_ATTACHMENT_SEARCH_SETTINGS_UPDATE',
    );
    expect(AdminActions).toContain('ADMIN_ATTACHMENT_SEARCH_SETTINGS_UPDATE');
  });
});

describe('MCP activity declarations', () => {
  const toolActions = ['MCP_TOOL_SEARCH_PAGES', 'MCP_TOOL_GET_PAGE_CONTENT'];
  const settingAction = 'ADMIN_MCP_SETTING_UPDATE';
  const allMcpActions = [...toolActions, settingAction];

  it('declares the three actions with their literal values', () => {
    expect(SupportedAction.ACTION_MCP_TOOL_SEARCH_PAGES).toBe(
      'MCP_TOOL_SEARCH_PAGES',
    );
    expect(SupportedAction.ACTION_MCP_TOOL_GET_PAGE_CONTENT).toBe(
      'MCP_TOOL_GET_PAGE_CONTENT',
    );
    expect(SupportedAction.ACTION_ADMIN_MCP_SETTING_UPDATE).toBe(settingAction);
    expect(AllSupportedActions).toEqual(expect.arrayContaining(allMcpActions));
  });

  it('keeps the tool actions out of every action group, so they are opt-in via additional actions', () => {
    for (const action of toolActions) {
      expect(AllEssentialActions).not.toContain(action);
      expect(AllSmallGroupActions).not.toContain(action);
      expect(AllMediumGroupActions).not.toContain(action);
      expect(AllLargeGroupActions).not.toContain(action);
    }
  });

  it('puts the setting update in the large group only', () => {
    expect(AllLargeGroupActions).toContain(settingAction);
    expect(AllEssentialActions).not.toContain(settingAction);
    expect(AllSmallGroupActions).not.toContain(settingAction);
    expect(AllMediumGroupActions).not.toContain(settingAction);
  });

  it('exposes the Mcp category', () => {
    expect(SupportedActionCategory.MCP).toBe('Mcp');
  });

  it('classifies the tool actions under Mcp and the setting update under Admin', () => {
    expect([...McpActions].sort()).toEqual([...toolActions].sort());
    expect(AdminActions).toContain(settingAction);
    expect(McpActions).not.toContain(settingAction);
  });
});
