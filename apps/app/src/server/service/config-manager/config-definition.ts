import { GrowiDeploymentType, GrowiServiceType } from '@growi/core/dist/consts';
import type {
  ConfigDefinition,
  Lang,
  NonBlankString,
} from '@growi/core/dist/interfaces';
import { defineConfig, toNonBlankString } from '@growi/core/dist/interfaces';

import type { AutoApplyPolicy } from '~/features/change-proposal/interfaces';
import type {
  AllowedModel,
  ModelProviderOptions,
} from '~/features/mastra/interfaces/allowed-model';
import type {
  AiProviderApiKeys,
  AiProvidersConfig,
} from '~/features/mastra/interfaces/provider-settings';
import type { PlantumlHttpMethod } from '~/features/plantuml/interfaces/http-method';
import { ActionGroupSize } from '~/interfaces/activity';
import { AttachmentMethodType } from '~/interfaces/attachment';
import type {
  IPageDeleteConfigValue,
  IPageDeleteConfigValueToProcessValidation,
} from '~/interfaces/page-delete-config';
import type { RegistrationMode } from '~/interfaces/registration-mode';
import { RehypeSanitizeType } from '~/interfaces/services/rehype-sanitize';

/*
 * Sort order for top level keys:
 *   1. autoInstall:*
 *   2. app:*
 *   3. security:*
 *   4. fileUpload:*, aws:*, gcs:*, azure:*, gridfs:*
 *   5. customize:*
 *   3. markdown:*
 *   N. (others)
 */
export const CONFIG_KEYS = [
  // Auto Install Settings
  'autoInstall:adminUsername',
  'autoInstall:adminName',
  'autoInstall:adminEmail',
  'autoInstall:adminPassword',
  'autoInstall:globalLang',
  'autoInstall:allowGuestMode',
  'autoInstall:serverDate',

  // App Settings
  'app:installed',
  'app:serviceInstanceId',
  'app:isV5Compatible',
  'app:isMaintenanceMode',
  'app:confidential',
  'app:title',
  'app:timezone',
  'app:globalLang',
  'app:fileUploadType',
  'app:plantumlUri',
  'app:plantumlHttpMethod',
  'app:drawioUri',
  'app:nchanUri',
  'app:siteUrl',
  'app:aiEnabled',
  'app:publishOpenAPI',
  'app:maxFileSize',
  'app:fileUploadTimeout',
  'app:fileUploadTotalLimit',
  'app:elasticsearchVersion',
  'app:elasticsearchUri',
  'app:elasticsearchRequestTimeout',
  'app:elasticsearchRejectUnauthorized',
  'app:elasticsearchMaxBodyLengthToIndex',
  'app:elasticsearchReindexBulkSize',
  'app:elasticsearchReindexOnBoot',
  'app:attachmentFullTextSearch:extractorUri',
  'app:attachmentFullTextSearch:extractorToken',
  'app:attachmentFullTextSearch:timeoutMs',
  'app:attachmentFullTextSearch:maxFileSizeBytes',
  'app:elasticsearchAuditlogReindexOnBoot',
  'app:growiCloudUri',
  'app:growiAppIdForCloud',
  'app:ogpUri',
  'app:minPasswordLength',
  'app:auditLogEnabled',
  'app:activityExpirationSeconds',
  'app:checkConfigurationValueStrictly',
  'app:revisionDiffMaxLookbackSeconds',
  'app:auditLogActionGroupSize',
  'app:auditLogAdditionalActions',
  'app:auditLogExcludeActions',
  'app:serviceType',
  'app:deploymentType',
  'app:ssrMaxRevisionBodyLength',
  'app:wipPageExpirationSeconds',
  'app:wipPageCleanupCronSchedule',
  'app:interruptedDuplicateRecoveryCronSchedule',
  'app:isReadOnlyForNewUser',
  'app:vaultEnabled',
  'app:vaultManagerEndpoint',
  'app:vaultManagerInternalSecret',
  'app:vaultBootstrapOnStart',
  'app:vaultBootstrapRetryMax',
  'app:vaultBootstrapRetryBaseMs',
  'app:vaultBootstrapRetryMaxMs',
  'app:vaultBootstrapHeartbeatIntervalMs',
  'app:vaultBootstrapHeartbeatStaleMs',
  'app:vaultBootstrapRetryDisabled',
  'app:vaultFullReconcileIntervalMs',
  'app:vaultReconcileMaxPagesPerUserRequest',
  'app:vaultReconcileMaxPagesPerAdminRequest',
  'app:vaultReconcileMaxConcurrentPerUser',
  'app:vaultReconcileMaxConcurrentSystem',
  'app:vaultReconcileHistoryRetentionDays',
  'app:vaultReconcileRejectWhenBootstrapNotDone',
  'app:vaultReconcileAdminBypassCapacityLimit',

  // Content-Disposition settings for MIME types
  'attachments:contentDisposition:inlineMimeTypes',
  'attachments:contentDisposition:attachmentMimeTypes',

  // Security Settings
  'security:wikiMode',
  'security:sessionMaxAge',
  'security:userUpperLimit',
  'security:trustProxyBool',
  'security:trustProxyCsv',
  'security:trustProxyHops',
  'security:passport-local:isEnabled',
  'security:passport-local:isPasswordResetEnabled',
  'security:passport-local:isEmailAuthenticationEnabled',
  'security:passport-saml:isEnabled',
  'security:passport-saml:entryPoint',
  'security:passport-saml:issuer',
  'security:passport-saml:cert',
  'security:passport-saml:callbackUrl',
  'security:passport-saml:attrMapId',
  'security:passport-saml:attrMapUsername',
  'security:passport-saml:attrMapMail',
  'security:passport-saml:attrMapFirstName',
  'security:passport-saml:attrMapLastName',
  'security:passport-saml:ABLCRule',
  'security:passport-oidc:timeoutMultiplier',
  'security:passport-oidc:discoveryRetries',
  'security:passport-oidc:oidcClientClockTolerance',
  'security:passport-oidc:oidcIssuerTimeoutOption',
  'security:disableLinkSharing',
  'security:restrictGuestMode',
  'security:registrationMode',
  'security:registrationWhitelist',
  'security:list-policy:hideRestrictedByOwner',
  'security:list-policy:hideRestrictedByGroup',
  'security:pageDeletionAuthority',
  'security:pageCompleteDeletionAuthority',
  'security:pageRecursiveDeletionAuthority',
  'security:pageRecursiveCompleteDeletionAuthority',
  'security:isAllGroupMembershipRequiredForPageCompleteDeletion',
  'security:disableUserPages',
  'security:user-homepage-deletion:isEnabled',
  'security:user-homepage-deletion:isForceDeleteUserHomepageOnUserDeletion',
  'security:isRomUserAllowedToComment',
  'security:passport-ldap:isEnabled',
  'security:passport-ldap:serverUrl',
  'security:passport-ldap:isUserBind',
  'security:passport-ldap:bindDN',
  'security:passport-ldap:bindDNPassword',
  'security:passport-ldap:searchFilter',
  'security:passport-ldap:attrMapUsername',
  'security:passport-ldap:attrMapName',
  'security:passport-ldap:attrMapMail',
  'security:passport-ldap:groupSearchBase',
  'security:passport-ldap:groupSearchFilter',
  'security:passport-ldap:groupDnProperty',
  'security:passport-ldap:isSameUsernameTreatedAsIdenticalUser',
  'security:passport-saml:isSameUsernameTreatedAsIdenticalUser',
  'security:passport-saml:isSameEmailTreatedAsIdenticalUser',
  'security:passport-google:isEnabled',
  'security:passport-google:clientId',
  'security:passport-google:clientSecret',
  'security:passport-google:isSameUsernameTreatedAsIdenticalUser',
  'security:passport-google:isSameEmailTreatedAsIdenticalUser',
  'security:passport-github:isEnabled',
  'security:passport-github:clientId',
  'security:passport-github:clientSecret',
  'security:passport-github:isSameUsernameTreatedAsIdenticalUser',
  'security:passport-github:isSameEmailTreatedAsIdenticalUser',
  'security:passport-oidc:clientId',
  'security:passport-oidc:clientSecret',
  'security:passport-oidc:isEnabled',
  'security:passport-oidc:issuerHost',
  'security:passport-oidc:authorizationEndpoint',
  'security:passport-oidc:tokenEndpoint',
  'security:passport-oidc:revocationEndpoint',
  'security:passport-oidc:introspectionEndpoint',
  'security:passport-oidc:userInfoEndpoint',
  'security:passport-oidc:endSessionEndpoint',
  'security:passport-oidc:registrationEndpoint',
  'security:passport-oidc:jwksUri',
  'security:passport-oidc:isSameUsernameTreatedAsIdenticalUser',
  'security:passport-oidc:isSameEmailTreatedAsIdenticalUser',

  // File Upload Settings
  'fileUpload:local:useInternalRedirect',
  'fileUpload:local:internalRedirectPath',

  // AWS Settings
  'aws:referenceFileWithRelayMode',
  'aws:lifetimeSecForTemporaryUrl',
  'aws:s3ObjectCannedACL',
  'aws:s3Bucket',
  'aws:s3Region',
  'aws:s3AccessKeyId',
  'aws:s3SecretAccessKey',
  'aws:s3CustomEndpoint',

  // GCS Settings
  'gcs:apiKeyJsonPath',
  'gcs:bucket',
  'gcs:uploadNamespace',
  'gcs:lifetimeSecForTemporaryUrl',
  'gcs:referenceFileWithRelayMode',

  // Azure Settings
  'azure:lifetimeSecForTemporaryUrl',
  'azure:referenceFileWithRelayMode',
  'azure:tenantId',
  'azure:clientId',
  'azure:clientSecret',
  'azure:storageAccountName',
  'azure:storageContainerName',

  // GridFS Settings
  'gridfs:totalLimit',

  // Mail Settings
  'mail:from',
  'mail:transmissionMethod',
  'mail:smtpHost',
  'mail:smtpPort',
  'mail:smtpUser',
  'mail:smtpPassword',
  'mail:sesSecretAccessKey',
  'mail:sesAccessKeyId',
  'mail:oauth2ClientId',
  'mail:oauth2ClientSecret',
  'mail:oauth2RefreshToken',
  'mail:oauth2User',

  // Customize Settings
  'customize:isEmailPublishedForNewUser',
  'customize:css',
  'customize:script',
  'customize:noscript',
  'customize:title',
  'customize:isDefaultLogo',
  'customize:highlightJsStyle',
  'customize:highlightJsStyleBorder',
  'customize:theme',
  'customize:isContainerFluid',
  'customize:isEnabledTimeline',
  'customize:isEnabledAttachTitleHeader',
  'customize:showPageLimitationS',
  'customize:showPageLimitationM',
  'customize:showPageLimitationL',
  'customize:showPageLimitationXL',
  'customize:isEnabledStaleNotification',
  'customize:isAllReplyShown',
  'customize:isSearchScopeChildrenAsDefault',
  'customize:showPageSideAuthors',
  'customize:isEnabledMarp',
  'customize:isSidebarCollapsedMode',

  // Markdown Settings
  'markdown:xss:tagWhitelist',
  'markdown:xss:attrWhitelist',
  'markdown:rehypeSanitize:isEnabledPrevention',
  'markdown:rehypeSanitize:option',
  'markdown:rehypeSanitize:tagNames',
  'markdown:rehypeSanitize:attributes',
  'markdown:isEnabledLinebreaks',
  'markdown:isEnabledLinebreaksInComments',
  'markdown:adminPreferredIndentSize',
  'markdown:isIndentSizeForced',

  // Slack Settings
  'slack:isIncomingWebhookPrioritized',
  'slack:incomingWebhookUrl',
  'slack:token',

  // Slackbot Settings
  'slackbot:currentBotType',
  'slackbot:proxyUri',
  'slackbot:withoutProxy:signingSecret',
  'slackbot:withoutProxy:botToken',
  'slackbot:withoutProxy:commandPermission',
  'slackbot:withoutProxy:eventActionsPermission',
  'slackbot:withProxy:saltForGtoP',
  'slackbot:withProxy:saltForPtoG',

  // AI Tools Settings
  'aiTools:suggestPathAgenticSearchLimit',
  'aiTools:suggestPathAgenticChildListingLimit',
  'aiTools:suggestPathAgenticTimeoutMs',

  // Mastra LLM Settings (multi-provider: several providers configurable at once).
  // Non-secret per-provider settings (enable flag + Azure connection settings),
  // stored as a single JSON Record keyed by provider. Replaces the former
  // single-provider ai:provider / ai:azureOpenaiSettings keys (no auto-migration).
  'ai:providers',
  // Per-provider API keys (secret), stored as a single JSON Record keyed by
  // provider. Replaces the former single ai:apiKey key (no auto-migration).
  'ai:providerApiKeys',
  // Allow-list of selectable models (provider + modelId + per-model
  // providerOptions + isDefault flag), stored as a single JSON array.
  'ai:allowedModels',
  // Suggest-path-specific providerOptions overlay (provider-agnostic),
  // deep-merged onto the effective model's catalog-declared providerOptions.
  'ai:providerOptions:suggestPathAgent',
  'ai:usageBaseModel',
  'ai:disabledReason',
  // Refresh paths for the vendored model catalog (startup refresh defaults ON)
  'ai:modelCatalogRefreshOnStartup',
  'ai:modelCatalogRefreshCronSchedule',

  // OpenTelemetry Settings
  'otel:enabled',
  'otel:isAppSiteUrlHashed',
  'otel:anonymizeInBestEffort',
  'otel:serviceInstanceId',

  // News Settings
  'news:isDeliveryEnabled',

  // S2S Messaging Pubsub Settings
  's2sMessagingPubsub:serverType',
  's2sMessagingPubsub:nchan:publishPath',
  's2sMessagingPubsub:nchan:subscribePath',
  's2sMessagingPubsub:nchan:channelId',

  // S2C Messaging Pubsub Settings
  's2cMessagingPubsub:connectionsLimit',
  's2cMessagingPubsub:connectionsLimitForAdmin',
  's2cMessagingPubsub:connectionsLimitForGuest',

  // Notification Settings
  'notification:owner-page:isEnabled',
  'notification:group-page:isEnabled',

  // External User Group Settings
  'external-user-group:ldap:groupMembershipAttributeType',
  'external-user-group:ldap:groupSearchBase',
  'external-user-group:ldap:groupMembershipAttribute',
  'external-user-group:ldap:groupChildGroupAttribute',
  'external-user-group:ldap:autoGenerateUserOnGroupSync',
  'external-user-group:ldap:preserveDeletedGroups',
  'external-user-group:ldap:groupNameAttribute',
  'external-user-group:ldap:groupDescriptionAttribute',
  'external-user-group:keycloak:host',
  'external-user-group:keycloak:groupRealm',
  'external-user-group:keycloak:groupSyncClientRealm',
  'external-user-group:keycloak:groupSyncClientID',
  'external-user-group:keycloak:groupSyncClientSecret',
  'external-user-group:keycloak:autoGenerateUserOnGroupSync',
  'external-user-group:keycloak:preserveDeletedGroups',
  'external-user-group:keycloak:groupDescriptionAttribute',

  // Control Flags for using only env vars
  'env:useOnlyEnvVars:app:attachmentFullTextSearch',
  'env:useOnlyEnvVars:app:siteUrl',
  'env:useOnlyEnvVars:app:fileUploadType',
  'env:useOnlyEnvVars:app:fileUploadRelayMode',
  'env:useOnlyEnvVars:security:passport-local',
  'env:useOnlyEnvVars:security:passport-saml',
  'env:useOnlyEnvVars:aws',
  'env:useOnlyEnvVars:gcs',
  'env:useOnlyEnvVars:azure',
  'env:useOnlyEnvVars:ai',

  // Page Bulk Export Settings
  'app:bulkExportJobExpirationSeconds',
  'app:bulkExportDownloadExpirationSeconds',
  'app:pageBulkExportJobCronSchedule',
  'app:checkPageBulkExportJobInProgressCronSchedule',
  'app:pageBulkExportJobCleanUpCronSchedule',
  'app:pageBulkExportParallelExecLimit',
  'app:pageBulkExportPdfConverterUri',
  'app:isBulkExportPagesEnabled',
  'env:useOnlyEnvVars:app:isBulkExportPagesEnabled',
  'app:bulkExportExternalImageAllowedHosts',
  'env:useOnlyEnvVars:app:bulkExportExternalImageAllowedHosts',
  'app:bulkExportExternalImageAllowPrivateAddresses',
  'app:bulkExportExternalImageMaxBytes',
  'app:bulkExportExternalImageMaxTotalBytes',
  'app:bulkExportExternalImageMaxCount',
  'app:bulkExportExternalImageTimeoutMs',

  // Access Token Settings
  'accessToken:deletionCronExpression',

  // Backlinks Settings
  'backlinks:drainIntervalMs',
  'backlinks:dutyCyclePercent',
  'backlinks:backfillDutyCyclePercent',
  'backlinks:backfillMaxPagesPerSecond',
  'backlinks:backfillMaxBodyKiB',

  // Change Proposal Settings
  'app:changeProposalEnabled',
  'app:changeProposalReviewersEnabled',
  'changeProposal:isEditEnabled',
  'changeProposal:isCreateEnabled',
  'changeProposal:isMoveEnabled',
  'changeProposal:autoApplyPolicy',
  'changeProposal:maxOperationsPerProposal',
  'changeProposal:maxProposalsPerUserPerDay',
  'changeProposal:pendingExpirationSeconds',
  'changeProposal:maintenanceCronSchedule',
  'changeProposal:perPageNotificationsEnabled',
  'env:useOnlyEnvVars:changeProposal',
] as const;

export type ConfigKey = (typeof CONFIG_KEYS)[number];

export const CONFIG_DEFINITIONS = {
  // Auto Install Settings
  'autoInstall:adminUsername': defineConfig<string | undefined>({
    envVarName: 'AUTO_INSTALL_ADMIN_USERNAME',
    envVarType: 'string',
    defaultValue: undefined,
  }),
  'autoInstall:adminName': defineConfig<string | undefined>({
    envVarName: 'AUTO_INSTALL_ADMIN_NAME',
    envVarType: 'string',
    defaultValue: undefined,
  }),
  'autoInstall:adminEmail': defineConfig<string | undefined>({
    envVarName: 'AUTO_INSTALL_ADMIN_EMAIL',
    envVarType: 'string',
    defaultValue: undefined,
  }),
  'autoInstall:adminPassword': defineConfig<string | undefined>({
    envVarName: 'AUTO_INSTALL_ADMIN_PASSWORD',
    envVarType: 'string',
    defaultValue: undefined,
    isSecret: true,
  }),
  'autoInstall:globalLang': defineConfig<Lang | undefined>({
    envVarName: 'AUTO_INSTALL_GLOBAL_LANG',
    envVarType: 'string',
    defaultValue: undefined,
  }),
  'autoInstall:allowGuestMode': defineConfig<boolean>({
    envVarName: 'AUTO_INSTALL_ALLOW_GUEST_MODE',
    defaultValue: false,
  }),
  'autoInstall:serverDate': defineConfig<string | undefined>({
    envVarName: 'AUTO_INSTALL_SERVER_DATE',
    envVarType: 'string',
    defaultValue: undefined,
  }),

  // App Settings
  'app:installed': defineConfig<boolean>({
    defaultValue: false,
  }),
  'app:serviceInstanceId': defineConfig<string>({
    defaultValue: '',
  }),
  'app:isV5Compatible': defineConfig<boolean>({
    defaultValue: false,
  }),
  'app:isMaintenanceMode': defineConfig<boolean>({
    defaultValue: false,
  }),
  'app:confidential': defineConfig<string | undefined>({
    defaultValue: undefined,
  }),
  'app:title': defineConfig<string | undefined>({
    defaultValue: undefined,
  }),
  'app:timezone': defineConfig<number | undefined>({
    defaultValue: undefined,
  }),
  'app:globalLang': defineConfig<string>({
    defaultValue: 'en_US',
  }),
  'app:fileUploadType': defineConfig<AttachmentMethodType>({
    envVarName: 'FILE_UPLOAD',
    defaultValue: AttachmentMethodType.aws,
  }),
  'app:plantumlUri': defineConfig<string>({
    envVarName: 'PLANTUML_URI',
    defaultValue: 'https://www.plantuml.com/plantuml',
  }),
  'app:plantumlHttpMethod': defineConfig<PlantumlHttpMethod | undefined>({
    envVarName: 'PLANTUML_HTTP_METHOD',
    envVarType: 'string',
    defaultValue: undefined,
  }),
  'app:drawioUri': defineConfig<string>({
    envVarName: 'DRAWIO_URI',
    defaultValue: 'https://embed.diagrams.net/',
  }),
  'app:nchanUri': defineConfig<string | undefined>({
    envVarName: 'NCHAN_URI',
    envVarType: 'string',
    defaultValue: undefined,
  }),
  'app:siteUrl': defineConfig<string | undefined>({
    envVarName: 'APP_SITE_URL',
    envVarType: 'string',
    defaultValue: undefined,
  }),
  'app:aiEnabled': defineConfig<boolean>({
    envVarName: 'AI_ENABLED',
    defaultValue: false,
  }),
  'app:publishOpenAPI': defineConfig<boolean>({
    envVarName: 'PUBLISH_OPEN_API',
    defaultValue: false,
  }),
  'app:maxFileSize': defineConfig<number>({
    envVarName: 'MAX_FILE_SIZE',
    defaultValue: Infinity,
  }),
  'app:fileUploadTimeout': defineConfig<number>({
    envVarName: 'FILE_UPLOAD_TIMEOUT',
    defaultValue: 10 * 60 * 1000, // 10 minutes
  }),
  'app:fileUploadTotalLimit': defineConfig<number>({
    envVarName: 'FILE_UPLOAD_TOTAL_LIMIT',
    defaultValue: Infinity,
  }),
  'app:elasticsearchVersion': defineConfig<8 | 9>({
    envVarName: 'ELASTICSEARCH_VERSION',
    defaultValue: 9,
  }),
  'app:elasticsearchUri': defineConfig<string | undefined>({
    envVarName: 'ELASTICSEARCH_URI',
    envVarType: 'string',
    defaultValue: undefined,
  }),
  'app:elasticsearchRequestTimeout': defineConfig<number>({
    envVarName: 'ELASTICSEARCH_REQUEST_TIMEOUT',
    defaultValue: 8000,
  }),
  'app:elasticsearchRejectUnauthorized': defineConfig<boolean>({
    envVarName: 'ELASTICSEARCH_REJECT_UNAUTHORIZED',
    defaultValue: false,
  }),
  'app:elasticsearchMaxBodyLengthToIndex': defineConfig<number>({
    envVarName: 'ELASTICSEARCH_MAX_BODY_LENGTH_TO_INDEX',
    defaultValue: 100000,
  }),
  'app:elasticsearchReindexBulkSize': defineConfig<number>({
    envVarName: 'ELASTICSEARCH_REINDEX_BULK_SIZE',
    defaultValue: 100,
  }),
  'app:elasticsearchReindexOnBoot': defineConfig<boolean>({
    envVarName: 'ELASTICSEARCH_REINDEX_ON_BOOT',
    defaultValue: false,
  }),
  'app:elasticsearchAuditlogReindexOnBoot': defineConfig<boolean>({
    envVarName: 'ELASTICSEARCH_AUDITLOG_REINDEX_ON_BOOT',
    defaultValue: false,
  }),

  // Attachment Full-Text Search Settings
  'app:attachmentFullTextSearch:extractorUri': defineConfig<string | undefined>(
    {
      envVarName: 'GROWI_ATTACHMENT_EXTRACTOR_URI',
      envVarType: 'string',
      defaultValue: undefined,
    },
  ),
  'app:attachmentFullTextSearch:extractorToken': defineConfig<
    string | undefined
  >({
    envVarName: 'GROWI_ATTACHMENT_EXTRACTOR_SERVICE_TOKEN',
    envVarType: 'string',
    defaultValue: undefined,
    isSecret: true,
  }),
  'app:attachmentFullTextSearch:timeoutMs': defineConfig<number>({
    envVarName: 'GROWI_ATTACHMENT_EXTRACTOR_TIMEOUT_MS',
    // Worst case on the extractor side is upload (15s) + conversion (55s) + cleanup (~4s); stay above it.
    defaultValue: 90000,
  }),
  'app:attachmentFullTextSearch:maxFileSizeBytes': defineConfig<number>({
    envVarName: 'GROWI_ATTACHMENT_EXTRACTOR_MAX_FILE_SIZE_BYTES',
    defaultValue: 52428800, // 50 MB
  }),

  'app:growiCloudUri': defineConfig<string | undefined>({
    envVarName: 'GROWI_CLOUD_URI',
    envVarType: 'string',
    defaultValue: undefined,
  }),
  'app:growiAppIdForCloud': defineConfig<number | undefined>({
    envVarName: 'GROWI_APP_ID_FOR_GROWI_CLOUD',
    envVarType: 'number',
    defaultValue: undefined,
  }),
  'app:ogpUri': defineConfig<string | undefined>({
    envVarName: 'OGP_URI',
    envVarType: 'string',
    defaultValue: undefined,
  }),
  'app:minPasswordLength': defineConfig<number>({
    envVarName: 'MIN_PASSWORD_LENGTH',
    defaultValue: 8,
  }),
  'app:auditLogEnabled': defineConfig<boolean>({
    envVarName: 'AUDIT_LOG_ENABLED',
    defaultValue: false,
  }),
  'app:activityExpirationSeconds': defineConfig<number>({
    envVarName: 'ACTIVITY_EXPIRATION_SECONDS',
    defaultValue: 2592000,
  }),
  'app:checkConfigurationValueStrictly': defineConfig<boolean>({
    envVarName: 'CHECK_CONFIGURATION_VALUE_STRICTLY',
    defaultValue: true,
  }),

  // Changes Index API: how far back (seconds from now) a request may look. Each cursor
  // page recomputes runs over the window, so this bounds the worst-case scan. Finite by
  // default (30 days); operators may tune it via the env var.
  'app:revisionDiffMaxLookbackSeconds': defineConfig<number>({
    envVarName: 'REVISION_DIFF_MAX_LOOKBACK_SECONDS',
    defaultValue: 2592000,
  }),
  'app:auditLogActionGroupSize': defineConfig<ActionGroupSize>({
    envVarName: 'AUDIT_LOG_ACTION_GROUP_SIZE',
    defaultValue: ActionGroupSize.Small,
  }),
  'app:auditLogAdditionalActions': defineConfig<string | undefined>({
    envVarName: 'AUDIT_LOG_ADDITIONAL_ACTIONS',
    envVarType: 'string',
    defaultValue: undefined,
  }),
  'app:auditLogExcludeActions': defineConfig<string | undefined>({
    envVarName: 'AUDIT_LOG_EXCLUDE_ACTIONS',
    envVarType: 'string',
    defaultValue: undefined,
  }),
  'app:serviceType': defineConfig<GrowiServiceType>({
    envVarName: 'SERVICE_TYPE',
    defaultValue: GrowiServiceType.onPremise,
  }),
  'app:deploymentType': defineConfig<GrowiDeploymentType>({
    envVarName: 'DEPLOYMENT_TYPE',
    defaultValue: GrowiDeploymentType.node,
  }),
  'app:ssrMaxRevisionBodyLength': defineConfig<number>({
    envVarName: 'SSR_MAX_REVISION_BODY_LENGTH',
    defaultValue: 3000,
  }),
  'app:wipPageExpirationSeconds': defineConfig<number>({
    envVarName: 'WIP_PAGE_EXPIRATION_SECONDS',
    defaultValue: 172800,
  }),
  // Sweep that deletes expired WIP pages. An empty value disables it, which an
  // operator needs when the sweep is too heavy for their wiki or must be run
  // out-of-band; the pages then simply keep their (unenforced) expiry.
  'app:wipPageCleanupCronSchedule': defineConfig<string>({
    envVarName: 'WIP_PAGE_CLEANUP_CRON_SCHEDULE',
    defaultValue: '0 3 * * *',
  }),
  // Recovers duplicates whose PageOperation stopped reporting progress: once
  // after start-up, then on this schedule. An empty value disables both; a
  // stalled duplicate then keeps its PageOperation, which blocks overlapping
  // operations on its paths.
  'app:interruptedDuplicateRecoveryCronSchedule': defineConfig<string>({
    envVarName: 'INTERRUPTED_DUPLICATE_RECOVERY_CRON_SCHEDULE',
    defaultValue: '*/10 * * * *',
  }),
  'app:isReadOnlyForNewUser': defineConfig<boolean>({
    envVarName: 'DEFAULT_USER_READONLY',
    defaultValue: false,
  }),
  // Vault Settings
  // Note: app:vaultManagerEndpoint and app:vaultManagerInternalSecret are read
  // from environment variables only — the VaultSettingsService must use ConfigSource.env.
  'app:vaultEnabled': defineConfig<boolean>({
    envVarName: 'VAULT_ENABLED',
    defaultValue: false,
  }),
  'app:vaultManagerEndpoint': defineConfig<string | undefined>({
    envVarName: 'VAULT_MANAGER_ENDPOINT',
    envVarType: 'string',
    defaultValue: undefined,
  }),
  'app:vaultManagerInternalSecret': defineConfig<string | undefined>({
    envVarName: 'VAULT_MANAGER_INTERNAL_SECRET',
    envVarType: 'string',
    defaultValue: undefined,
    isSecret: true,
  }),
  'app:vaultBootstrapOnStart': defineConfig<'true' | 'false' | 'force'>({
    envVarName: 'VAULT_BOOTSTRAP_ON_START',
    defaultValue: 'false',
    isSecret: false,
  }),
  'app:vaultBootstrapRetryMax': defineConfig<number>({
    envVarName: 'VAULT_BOOTSTRAP_RETRY_MAX',
    defaultValue: 5,
  }),
  'app:vaultBootstrapRetryBaseMs': defineConfig<number>({
    envVarName: 'VAULT_BOOTSTRAP_RETRY_BASE_MS',
    defaultValue: 30_000,
  }),
  'app:vaultBootstrapRetryMaxMs': defineConfig<number>({
    envVarName: 'VAULT_BOOTSTRAP_RETRY_MAX_MS',
    defaultValue: 1_800_000, // 30 * 60_000
  }),
  'app:vaultBootstrapHeartbeatIntervalMs': defineConfig<number>({
    envVarName: 'VAULT_BOOTSTRAP_HEARTBEAT_INTERVAL_MS',
    defaultValue: 10_000,
  }),
  'app:vaultBootstrapHeartbeatStaleMs': defineConfig<number>({
    envVarName: 'VAULT_BOOTSTRAP_HEARTBEAT_STALE_MS',
    defaultValue: 60_000,
  }),
  'app:vaultBootstrapRetryDisabled': defineConfig<boolean>({
    envVarName: 'VAULT_BOOTSTRAP_RETRY_DISABLED',
    defaultValue: false,
  }),
  'app:vaultFullReconcileIntervalMs': defineConfig<number>({
    envVarName: 'VAULT_FULL_RECONCILE_INTERVAL_MS',
    defaultValue: 86_400_000, // 24 * 60 * 60_000
  }),
  'app:vaultReconcileMaxPagesPerUserRequest': defineConfig<number>({
    envVarName: 'VAULT_RECONCILE_MAX_PAGES_PER_USER_REQUEST',
    defaultValue: 1000,
  }),
  'app:vaultReconcileMaxPagesPerAdminRequest': defineConfig<number>({
    envVarName: 'VAULT_RECONCILE_MAX_PAGES_PER_ADMIN_REQUEST',
    defaultValue: 1000,
  }),
  'app:vaultReconcileMaxConcurrentPerUser': defineConfig<number>({
    envVarName: 'VAULT_RECONCILE_MAX_CONCURRENT_PER_USER',
    defaultValue: 1,
  }),
  'app:vaultReconcileMaxConcurrentSystem': defineConfig<number>({
    envVarName: 'VAULT_RECONCILE_MAX_CONCURRENT_SYSTEM',
    defaultValue: 3,
  }),
  'app:vaultReconcileHistoryRetentionDays': defineConfig<number>({
    envVarName: 'VAULT_RECONCILE_HISTORY_RETENTION_DAYS',
    defaultValue: 30,
  }),
  'app:vaultReconcileRejectWhenBootstrapNotDone': defineConfig<boolean>({
    envVarName: 'VAULT_RECONCILE_REJECT_WHEN_BOOTSTRAP_NOT_DONE',
    defaultValue: true,
  }),
  'app:vaultReconcileAdminBypassCapacityLimit': defineConfig<boolean>({
    envVarName: 'VAULT_RECONCILE_ADMIN_BYPASS_CAPACITY_LIMIT',
    defaultValue: false,
  }),

  // Attachment Content-Disposition settings
  'attachments:contentDisposition:inlineMimeTypes': defineConfig<{
    inlineMimeTypes: string[];
  }>({
    defaultValue: {
      inlineMimeTypes: [],
    },
  }),

  'attachments:contentDisposition:attachmentMimeTypes': defineConfig<{
    attachmentMimeTypes: string[];
  }>({
    defaultValue: {
      attachmentMimeTypes: [],
    },
  }),

  // Security Settings
  'security:wikiMode': defineConfig<string | undefined>({
    envVarName: 'FORCE_WIKI_MODE',
    envVarType: 'string',
    defaultValue: undefined,
  }),
  'security:sessionMaxAge': defineConfig<number | undefined>({
    envVarName: 'SESSION_MAX_AGE',
    envVarType: 'number',
    defaultValue: undefined,
    isSecret: true,
  }),
  'security:userUpperLimit': defineConfig<number>({
    envVarName: 'USER_UPPER_LIMIT',
    defaultValue: Infinity,
  }),
  'security:trustProxyBool': defineConfig<boolean | undefined>({
    envVarName: 'TRUST_PROXY_BOOL',
    envVarType: 'boolean',
    defaultValue: undefined,
    isSecret: true,
  }),
  'security:trustProxyCsv': defineConfig<string | undefined>({
    envVarName: 'TRUST_PROXY_CSV',
    envVarType: 'string',
    defaultValue: undefined,
    isSecret: true,
  }),
  'security:trustProxyHops': defineConfig<number | undefined>({
    envVarName: 'TRUST_PROXY_HOPS',
    envVarType: 'number',
    defaultValue: undefined,
    isSecret: true,
  }),
  'security:passport-local:isEnabled': defineConfig<boolean>({
    envVarName: 'LOCAL_STRATEGY_ENABLED',
    defaultValue: true,
  }),
  'security:passport-local:isPasswordResetEnabled': defineConfig<boolean>({
    envVarName: 'LOCAL_STRATEGY_PASSWORD_RESET_ENABLED',
    defaultValue: true,
  }),
  'security:passport-local:isEmailAuthenticationEnabled': defineConfig<boolean>(
    {
      envVarName: 'LOCAL_STRATEGY_EMAIL_AUTHENTICATION_ENABLED',
      defaultValue: false,
    },
  ),
  'security:passport-saml:isEnabled': defineConfig<boolean>({
    envVarName: 'SAML_ENABLED',
    defaultValue: false,
  }),
  'security:passport-saml:callbackUrl': defineConfig<
    NonBlankString | undefined
  >({
    envVarName: 'SAML_CALLBACK_URI',
    envVarType: 'string',
    defaultValue: undefined,
  }),
  'security:passport-saml:attrMapId': defineConfig<NonBlankString | undefined>({
    envVarName: 'SAML_ATTR_MAPPING_ID',
    envVarType: 'string',
    defaultValue: undefined,
  }),
  'security:passport-saml:attrMapUsername': defineConfig<
    NonBlankString | undefined
  >({
    envVarName: 'SAML_ATTR_MAPPING_USERNAME',
    envVarType: 'string',
    defaultValue: undefined,
  }),
  'security:passport-saml:attrMapMail': defineConfig<
    NonBlankString | undefined
  >({
    envVarName: 'SAML_ATTR_MAPPING_MAIL',
    envVarType: 'string',
    defaultValue: undefined,
  }),
  'security:passport-saml:attrMapFirstName': defineConfig<
    NonBlankString | undefined
  >({
    envVarName: 'SAML_ATTR_MAPPING_FIRST_NAME',
    envVarType: 'string',
    defaultValue: undefined,
  }),
  'security:passport-saml:attrMapLastName': defineConfig<
    NonBlankString | undefined
  >({
    envVarName: 'SAML_ATTR_MAPPING_LAST_NAME',
    envVarType: 'string',
    defaultValue: undefined,
  }),
  'security:passport-saml:ABLCRule': defineConfig<NonBlankString | undefined>({
    envVarName: 'SAML_ABLC_RULE',
    envVarType: 'string',
    defaultValue: undefined,
  }),
  'security:passport-saml:entryPoint': defineConfig<NonBlankString | undefined>(
    {
      envVarName: 'SAML_ENTRY_POINT',
      envVarType: 'string',
      defaultValue: undefined,
    },
  ),
  'security:passport-saml:issuer': defineConfig<NonBlankString | undefined>({
    envVarName: 'SAML_ISSUER',
    envVarType: 'string',
    defaultValue: undefined,
  }),
  'security:passport-saml:cert': defineConfig<NonBlankString | undefined>({
    envVarName: 'SAML_CERT',
    envVarType: 'string',
    defaultValue: undefined,
  }),
  'security:passport-oidc:timeoutMultiplier': defineConfig<number>({
    envVarName: 'OIDC_TIMEOUT_MULTIPLIER',
    defaultValue: 1.5,
  }),
  'security:passport-oidc:discoveryRetries': defineConfig<number>({
    envVarName: 'OIDC_DISCOVERY_RETRIES',
    defaultValue: 3,
  }),
  'security:passport-oidc:oidcClientClockTolerance': defineConfig<number>({
    envVarName: 'OIDC_CLIENT_CLOCK_TOLERANCE',
    defaultValue: 60,
  }),
  'security:passport-oidc:oidcIssuerTimeoutOption': defineConfig<number>({
    envVarName: 'OIDC_ISSUER_TIMEOUT_OPTION',
    defaultValue: 5000,
  }),
  'security:disableLinkSharing': defineConfig<boolean>({
    defaultValue: false,
  }),
  'security:restrictGuestMode': defineConfig<string>({
    defaultValue: 'Deny',
  }),
  'security:registrationMode': defineConfig<RegistrationMode>({
    defaultValue: 'Open',
  }),
  'security:registrationWhitelist': defineConfig<string[]>({
    defaultValue: [],
  }),
  'security:list-policy:hideRestrictedByOwner': defineConfig<boolean>({
    defaultValue: false,
  }),
  'security:list-policy:hideRestrictedByGroup': defineConfig<boolean>({
    defaultValue: false,
  }),
  'security:pageDeletionAuthority': defineConfig<
    IPageDeleteConfigValueToProcessValidation | undefined
  >({
    defaultValue: undefined,
  }),
  'security:pageCompleteDeletionAuthority': defineConfig<
    IPageDeleteConfigValueToProcessValidation | undefined
  >({
    defaultValue: undefined,
  }),
  'security:pageRecursiveDeletionAuthority': defineConfig<
    IPageDeleteConfigValue | undefined
  >({
    defaultValue: undefined,
  }),
  'security:pageRecursiveCompleteDeletionAuthority': defineConfig<
    IPageDeleteConfigValue | undefined
  >({
    defaultValue: undefined,
  }),
  'security:isAllGroupMembershipRequiredForPageCompleteDeletion':
    defineConfig<boolean>({
      defaultValue: true,
    }),
  'security:disableUserPages': defineConfig<boolean>({
    defaultValue: false,
  }),
  'security:user-homepage-deletion:isEnabled': defineConfig<boolean>({
    defaultValue: false,
  }),
  'security:user-homepage-deletion:isForceDeleteUserHomepageOnUserDeletion':
    defineConfig<boolean>({
      defaultValue: false,
    }),
  'security:isRomUserAllowedToComment': defineConfig<boolean>({
    defaultValue: false,
  }),
  'security:passport-ldap:isEnabled': defineConfig<boolean>({
    defaultValue: false,
  }),
  'security:passport-ldap:serverUrl': defineConfig<string | undefined>({
    defaultValue: undefined,
  }),
  'security:passport-ldap:isUserBind': defineConfig<boolean | undefined>({
    defaultValue: undefined,
  }),
  'security:passport-ldap:bindDN': defineConfig<string | undefined>({
    defaultValue: undefined,
  }),
  'security:passport-ldap:bindDNPassword': defineConfig<string | undefined>({
    defaultValue: undefined,
  }),
  'security:passport-ldap:searchFilter': defineConfig<string | undefined>({
    defaultValue: undefined,
  }),
  'security:passport-ldap:attrMapUsername': defineConfig<string | undefined>({
    defaultValue: undefined,
  }),
  'security:passport-ldap:attrMapName': defineConfig<string | undefined>({
    defaultValue: undefined,
  }),
  'security:passport-ldap:attrMapMail': defineConfig<string | undefined>({
    defaultValue: undefined,
  }),
  'security:passport-ldap:groupSearchBase': defineConfig<string | undefined>({
    defaultValue: undefined,
  }),
  'security:passport-ldap:groupSearchFilter': defineConfig<string | undefined>({
    defaultValue: undefined,
  }),
  'security:passport-ldap:groupDnProperty': defineConfig<string | undefined>({
    defaultValue: undefined,
  }),
  'security:passport-ldap:isSameUsernameTreatedAsIdenticalUser':
    defineConfig<boolean>({
      defaultValue: false,
    }),
  'security:passport-saml:isSameEmailTreatedAsIdenticalUser':
    defineConfig<boolean>({
      defaultValue: false,
    }),
  'security:passport-saml:isSameUsernameTreatedAsIdenticalUser':
    defineConfig<boolean>({
      defaultValue: false,
    }),
  'security:passport-google:isEnabled': defineConfig<boolean>({
    defaultValue: false,
  }),
  'security:passport-google:clientId': defineConfig<NonBlankString | undefined>(
    {
      defaultValue: undefined,
    },
  ),
  'security:passport-google:clientSecret': defineConfig<
    NonBlankString | undefined
  >({
    defaultValue: undefined,
  }),
  'security:passport-google:isSameUsernameTreatedAsIdenticalUser':
    defineConfig<boolean>({
      defaultValue: false,
    }),
  'security:passport-google:isSameEmailTreatedAsIdenticalUser':
    defineConfig<boolean>({
      defaultValue: false,
    }),
  'security:passport-github:isEnabled': defineConfig<boolean>({
    defaultValue: false,
  }),
  'security:passport-github:clientId': defineConfig<string | undefined>({
    defaultValue: undefined,
  }),
  'security:passport-github:clientSecret': defineConfig<string | undefined>({
    defaultValue: undefined,
  }),
  'security:passport-github:isSameUsernameTreatedAsIdenticalUser':
    defineConfig<boolean>({
      defaultValue: false,
    }),
  'security:passport-github:isSameEmailTreatedAsIdenticalUser':
    defineConfig<boolean>({
      defaultValue: false,
    }),
  'security:passport-oidc:clientId': defineConfig<string | undefined>({
    defaultValue: undefined,
  }),
  'security:passport-oidc:clientSecret': defineConfig<string | undefined>({
    defaultValue: undefined,
  }),
  'security:passport-oidc:isEnabled': defineConfig<boolean>({
    defaultValue: false,
  }),
  'security:passport-oidc:issuerHost': defineConfig<string | undefined>({
    defaultValue: undefined,
  }),
  'security:passport-oidc:authorizationEndpoint': defineConfig<
    string | undefined
  >({
    defaultValue: undefined,
  }),
  'security:passport-oidc:tokenEndpoint': defineConfig<string | undefined>({
    defaultValue: undefined,
  }),
  'security:passport-oidc:revocationEndpoint': defineConfig<string | undefined>(
    {
      defaultValue: undefined,
    },
  ),
  'security:passport-oidc:introspectionEndpoint': defineConfig<
    string | undefined
  >({
    defaultValue: undefined,
  }),
  'security:passport-oidc:userInfoEndpoint': defineConfig<string | undefined>({
    defaultValue: undefined,
  }),
  'security:passport-oidc:endSessionEndpoint': defineConfig<string | undefined>(
    {
      defaultValue: undefined,
    },
  ),
  'security:passport-oidc:registrationEndpoint': defineConfig<
    string | undefined
  >({
    defaultValue: undefined,
  }),
  'security:passport-oidc:jwksUri': defineConfig<string | undefined>({
    defaultValue: undefined,
  }),
  'security:passport-oidc:isSameUsernameTreatedAsIdenticalUser':
    defineConfig<boolean>({
      defaultValue: false,
    }),
  'security:passport-oidc:isSameEmailTreatedAsIdenticalUser':
    defineConfig<boolean>({
      defaultValue: false,
    }),

  // File Upload Settings
  'fileUpload:local:useInternalRedirect': defineConfig<boolean>({
    envVarName: 'FILE_UPLOAD_LOCAL_USE_INTERNAL_REDIRECT',
    defaultValue: false,
  }),
  'fileUpload:local:internalRedirectPath': defineConfig<string>({
    envVarName: 'FILE_UPLOAD_LOCAL_INTERNAL_REDIRECT_PATH',
    defaultValue: '/growi-internal/',
  }),

  // AWS Settings
  'aws:referenceFileWithRelayMode': defineConfig<boolean>({
    envVarName: 'S3_REFERENCE_FILE_WITH_RELAY_MODE',
    defaultValue: false,
  }),
  'aws:lifetimeSecForTemporaryUrl': defineConfig<number>({
    envVarName: 'S3_LIFETIME_SEC_FOR_TEMPORARY_URL',
    defaultValue: 120,
  }),
  'aws:s3ObjectCannedACL': defineConfig<string | undefined>({
    envVarName: 'S3_OBJECT_ACL',
    envVarType: 'string',
    defaultValue: undefined,
  }),
  'aws:s3Bucket': defineConfig<NonBlankString>({
    envVarName: 'S3_BUCKET',
    defaultValue: toNonBlankString('growi'),
  }),
  'aws:s3Region': defineConfig<NonBlankString>({
    envVarName: 'S3_REGION',
    defaultValue: toNonBlankString('ap-northeast-1'),
  }),
  'aws:s3AccessKeyId': defineConfig<NonBlankString | undefined>({
    envVarName: 'S3_ACCESS_KEY_ID',
    envVarType: 'string',
    defaultValue: undefined,
  }),
  'aws:s3SecretAccessKey': defineConfig<NonBlankString | undefined>({
    envVarName: 'S3_SECRET_ACCESS_KEY',
    envVarType: 'string',
    defaultValue: undefined,
    isSecret: true,
  }),
  'aws:s3CustomEndpoint': defineConfig<NonBlankString | undefined>({
    envVarName: 'S3_CUSTOM_ENDPOINT',
    envVarType: 'string',
    defaultValue: undefined,
  }),

  // GCS Settings
  'gcs:apiKeyJsonPath': defineConfig<NonBlankString | undefined>({
    envVarName: 'GCS_API_KEY_JSON_PATH',
    envVarType: 'string',
    defaultValue: undefined,
  }),
  'gcs:bucket': defineConfig<NonBlankString | undefined>({
    envVarName: 'GCS_BUCKET',
    envVarType: 'string',
    defaultValue: undefined,
  }),
  'gcs:uploadNamespace': defineConfig<string>({
    envVarName: 'GCS_UPLOAD_NAMESPACE',
    defaultValue: '',
  }),
  'gcs:lifetimeSecForTemporaryUrl': defineConfig<number>({
    envVarName: 'GCS_LIFETIME_SEC_FOR_TEMPORARY_URL',
    defaultValue: 120,
  }),
  'gcs:referenceFileWithRelayMode': defineConfig<boolean>({
    envVarName: 'GCS_REFERENCE_FILE_WITH_RELAY_MODE',
    defaultValue: false,
  }),

  // Azure Settings
  'azure:lifetimeSecForTemporaryUrl': defineConfig<number>({
    envVarName: 'AZURE_LIFETIME_SEC_FOR_TEMPORARY_URL',
    defaultValue: 120,
  }),
  'azure:referenceFileWithRelayMode': defineConfig<boolean>({
    envVarName: 'AZURE_REFERENCE_FILE_WITH_RELAY_MODE',
    defaultValue: false,
  }),
  'azure:tenantId': defineConfig<NonBlankString | undefined>({
    envVarName: 'AZURE_TENANT_ID',
    envVarType: 'string',
    defaultValue: undefined,
  }),
  'azure:clientId': defineConfig<NonBlankString | undefined>({
    envVarName: 'AZURE_CLIENT_ID',
    envVarType: 'string',
    defaultValue: undefined,
  }),
  'azure:clientSecret': defineConfig<NonBlankString | undefined>({
    envVarName: 'AZURE_CLIENT_SECRET',
    envVarType: 'string',
    defaultValue: undefined,
    isSecret: true,
  }),
  'azure:storageAccountName': defineConfig<string | undefined>({
    envVarName: 'AZURE_STORAGE_ACCOUNT_NAME',
    envVarType: 'string',
    defaultValue: undefined,
  }),
  'azure:storageContainerName': defineConfig<string | undefined>({
    envVarName: 'AZURE_STORAGE_CONTAINER_NAME',
    envVarType: 'string',
    defaultValue: undefined,
  }),

  // GridFS Settings
  'gridfs:totalLimit': defineConfig<number | undefined>({
    envVarName: 'MONGO_GRIDFS_TOTAL_LIMIT',
    envVarType: 'number',
    defaultValue: undefined,
  }),

  // Mail Settings
  'mail:from': defineConfig<string | undefined>({
    defaultValue: undefined,
  }),
  'mail:transmissionMethod': defineConfig<
    'smtp' | 'ses' | 'oauth2' | undefined
  >({
    defaultValue: undefined,
  }),
  'mail:smtpHost': defineConfig<string | undefined>({
    defaultValue: undefined,
  }),
  'mail:smtpPort': defineConfig<string | undefined>({
    defaultValue: undefined,
  }),
  'mail:smtpUser': defineConfig<string | undefined>({
    defaultValue: undefined,
  }),
  'mail:smtpPassword': defineConfig<string | undefined>({
    defaultValue: undefined,
  }),
  'mail:sesAccessKeyId': defineConfig<string | undefined>({
    defaultValue: undefined,
  }),
  'mail:sesSecretAccessKey': defineConfig<string | undefined>({
    defaultValue: undefined,
  }),
  'mail:oauth2ClientId': defineConfig<NonBlankString | undefined>({
    defaultValue: undefined,
  }),
  'mail:oauth2ClientSecret': defineConfig<NonBlankString | undefined>({
    defaultValue: undefined,
    isSecret: true,
  }),
  'mail:oauth2RefreshToken': defineConfig<NonBlankString | undefined>({
    defaultValue: undefined,
    isSecret: true,
  }),
  'mail:oauth2User': defineConfig<NonBlankString | undefined>({
    defaultValue: undefined,
  }),

  // Customize Settings
  'customize:isEmailPublishedForNewUser': defineConfig<boolean>({
    envVarName: 'DEFAULT_EMAIL_PUBLISHED',
    defaultValue: true,
  }),
  'customize:css': defineConfig<string | undefined>({
    defaultValue: undefined,
  }),
  'customize:script': defineConfig<string | undefined>({
    defaultValue: undefined,
  }),
  'customize:noscript': defineConfig<string | undefined>({
    defaultValue: undefined,
  }),
  'customize:title': defineConfig<string | undefined>({
    defaultValue: undefined,
  }),
  'customize:isDefaultLogo': defineConfig<boolean>({
    defaultValue: true,
  }),
  'customize:highlightJsStyle': defineConfig<string>({
    defaultValue: 'github',
  }),
  'customize:highlightJsStyleBorder': defineConfig<boolean>({
    defaultValue: false,
  }),
  'customize:theme': defineConfig<string>({
    defaultValue: 'default',
  }),
  'customize:isContainerFluid': defineConfig<boolean>({
    defaultValue: false,
  }),
  'customize:isEnabledTimeline': defineConfig<boolean>({
    defaultValue: true,
  }),
  'customize:isEnabledAttachTitleHeader': defineConfig<boolean>({
    defaultValue: false,
  }),
  'customize:showPageLimitationS': defineConfig<number>({
    defaultValue: 20,
  }),
  'customize:showPageLimitationM': defineConfig<number>({
    defaultValue: 10,
  }),
  'customize:showPageLimitationL': defineConfig<number>({
    defaultValue: 50,
  }),
  'customize:showPageLimitationXL': defineConfig<number>({
    defaultValue: 20,
  }),
  'customize:isEnabledStaleNotification': defineConfig<boolean>({
    defaultValue: false,
  }),
  'customize:isAllReplyShown': defineConfig<boolean>({
    defaultValue: false,
  }),
  'customize:isSearchScopeChildrenAsDefault': defineConfig<boolean>({
    defaultValue: false,
  }),
  'customize:showPageSideAuthors': defineConfig<boolean>({
    defaultValue: false,
  }),
  'customize:isEnabledMarp': defineConfig<boolean>({
    defaultValue: true,
  }),
  'customize:isSidebarCollapsedMode': defineConfig<boolean>({
    defaultValue: false,
  }),
  // Markdown Settings
  'markdown:xss:tagWhitelist': defineConfig<string[]>({
    defaultValue: [],
  }),
  'markdown:xss:attrWhitelist': defineConfig<string[]>({
    defaultValue: [],
  }),
  'markdown:rehypeSanitize:isEnabledPrevention': defineConfig<boolean>({
    defaultValue: true,
  }),
  'markdown:rehypeSanitize:option': defineConfig<RehypeSanitizeType>({
    defaultValue: RehypeSanitizeType.RECOMMENDED,
  }),
  'markdown:rehypeSanitize:tagNames': defineConfig<string[]>({
    defaultValue: [],
  }),
  'markdown:rehypeSanitize:attributes': defineConfig<string>({
    defaultValue: '{}',
  }),
  'markdown:isEnabledLinebreaks': defineConfig<boolean>({
    defaultValue: false,
  }),
  'markdown:isEnabledLinebreaksInComments': defineConfig<boolean>({
    defaultValue: true,
  }),
  'markdown:adminPreferredIndentSize': defineConfig<number>({
    defaultValue: 4,
  }),
  'markdown:isIndentSizeForced': defineConfig<boolean>({
    defaultValue: false,
  }),

  // Slack Settings
  'slack:isIncomingWebhookPrioritized': defineConfig<boolean>({
    defaultValue: false,
  }),
  'slack:incomingWebhookUrl': defineConfig<string | undefined>({
    defaultValue: undefined,
  }),
  'slack:token': defineConfig<string | undefined>({
    defaultValue: undefined,
  }),

  // Slackbot Settings
  'slackbot:currentBotType': defineConfig<string | undefined>({
    envVarName: 'SLACKBOT_TYPE',
    envVarType: 'string',
    defaultValue: undefined,
  }),
  'slackbot:proxyUri': defineConfig<NonBlankString | undefined>({
    envVarName: 'SLACKBOT_INTEGRATION_PROXY_URI',
    envVarType: 'string',
    defaultValue: undefined,
  }),
  'slackbot:withoutProxy:signingSecret': defineConfig<string | undefined>({
    envVarName: 'SLACKBOT_WITHOUT_PROXY_SIGNING_SECRET',
    envVarType: 'string',
    defaultValue: undefined,
    isSecret: true,
  }),
  'slackbot:withoutProxy:botToken': defineConfig<string | undefined>({
    envVarName: 'SLACKBOT_WITHOUT_PROXY_BOT_TOKEN',
    envVarType: 'string',
    defaultValue: undefined,
    isSecret: true,
  }),
  'slackbot:withoutProxy:commandPermission': defineConfig<string | undefined>({
    envVarName: 'SLACKBOT_WITHOUT_PROXY_COMMAND_PERMISSION',
    envVarType: 'string',
    defaultValue: undefined,
  }),
  'slackbot:withoutProxy:eventActionsPermission': defineConfig<
    string | undefined
  >({
    envVarName: 'SLACKBOT_WITHOUT_PROXY_EVENT_ACTIONS_PERMISSION',
    envVarType: 'string',
    defaultValue: undefined,
  }),
  'slackbot:withProxy:saltForGtoP': defineConfig<string>({
    envVarName: 'SLACKBOT_WITH_PROXY_SALT_FOR_GTOP',
    defaultValue: 'gtop',
    isSecret: true,
  }),
  'slackbot:withProxy:saltForPtoG': defineConfig<string>({
    envVarName: 'SLACKBOT_WITH_PROXY_SALT_FOR_PTOG',
    defaultValue: 'ptog',
    isSecret: true,
  }),

  // AI chat (Mastra) Settings — multi-provider: several providers can be
  // configured at once, one fixed slot per supported provider.
  //
  // The provider configuration is split into two Record keys along the
  // secret/non-secret boundary, so the admin API can return the non-secret
  // part as-is while the secret part stays maskable:
  //  - ai:providers       — per-provider settings (enable flag + Azure
  //                         connection settings). NOT secret.
  //  - ai:providerApiKeys — per-provider API keys. Secret.
  // They replace the former single-provider ai:provider / ai:apiKey /
  // ai:azureOpenaiSettings keys (deliberately no auto-migration — pre-release
  // replacement: an install that only has old-format values resolves these to
  // null and is treated as "AI not configured").
  //
  // Stored/loaded as JSON: the DB value is the serialized Record, and the
  // AI_PROVIDERS / AI_PROVIDER_API_KEYS env vars are JSON strings. The default
  // is null (NOT {}) so "never configured" stays observable; typeof null is
  // 'object', so the loader still selects its JSON-parse branch for the env
  // vars. A malformed env var fails soft to null as well — accessors guard the
  // shape defensively and treat null as unset.
  'ai:providers': defineConfig<AiProvidersConfig | null>({
    envVarName: 'AI_PROVIDERS',
    envVarType: 'object',
    defaultValue: null,
  }),
  'ai:providerApiKeys': defineConfig<AiProviderApiKeys | null>({
    envVarName: 'AI_PROVIDER_API_KEYS',
    envVarType: 'object',
    defaultValue: null,
    isSecret: true,
  }),
  // Allow-list of selectable models. Each entry bundles the owning provider
  // (required — a model is identified by the (provider, modelId) pair), the
  // model id (the Azure *deployment name* for the azure-openai provider),
  // optional per-model AI SDK `providerOptions` (provider-namespaced), and an
  // `isDefault` flag marking the single global default across all providers.
  //
  // Stored/loaded as JSON: the DB value is the serialized array, and the
  // AI_ALLOWED_MODELS env var is a JSON string. defaultValue is an array ([]) so
  // the loader treats env/DB values as JSON (typeof defaultValue === 'object')
  // and getConfig falls back to [] when unset (= AI not configured).
  'ai:allowedModels': defineConfig<AllowedModel[] | undefined>({
    envVarName: 'AI_ALLOWED_MODELS',
    defaultValue: [],
  }),

  // Suggest-path-specific providerOptions overlay. Same provider-namespaced
  // ModelProviderOptions shape as ai:allowedModels[].providerOptions (e.g.
  // {"openai":{"reasoningEffort":"minimal"}}); the agentic engine deep-merges
  // it (per provider namespace) onto the effective model's catalog-declared
  // options. null means "unset": catalog options pass through unchanged.
  // Option validity per model is left to the provider, not pinned here.
  //
  // Stored/loaded as JSON: the DB value is the serialized Record, and the env
  // var is a JSON string. typeof null is 'object', so the loader still
  // selects its JSON-parse branch for the env var.
  'ai:providerOptions:suggestPathAgent':
    defineConfig<ModelProviderOptions | null>({
      envVarName: 'AI_SUGGEST_PATH_AGENT_PROVIDER_OPTIONS',
      envVarType: 'object',
      defaultValue: null,
    }),

  // AI Tools Settings
  'aiTools:suggestPathAgenticSearchLimit': defineConfig<number>({
    envVarName: 'AI_TOOLS_SUGGEST_PATH_AGENTIC_SEARCH_LIMIT',
    defaultValue: 5,
  }),
  'aiTools:suggestPathAgenticChildListingLimit': defineConfig<number>({
    envVarName: 'AI_TOOLS_SUGGEST_PATH_AGENTIC_CHILD_LISTING_LIMIT',
    defaultValue: 5,
  }),
  'aiTools:suggestPathAgenticTimeoutMs': defineConfig<number>({
    envVarName: 'AI_TOOLS_SUGGEST_PATH_AGENTIC_TIMEOUT_MS',
    defaultValue: 60_000,
  }),

  // Usage-metering inputs injected by the deployment (e.g. GROWI.cloud). Both
  // are in the env:useOnlyEnvVars:ai group and are read with ConfigSource.env,
  // so a DB value is never used. They have no admin-form counterpart.
  // ai:usageBaseModel is a model key (`provider/modelId`); ai:disabledReason is
  // an opaque reason code.
  'ai:usageBaseModel': defineConfig<string | undefined>({
    envVarName: 'AI_USAGE_BASE_MODEL',
    envVarType: 'string',
    defaultValue: undefined,
  }),
  'ai:disabledReason': defineConfig<string | undefined>({
    envVarName: 'AI_DISABLED_REASON',
    envVarType: 'string',
    defaultValue: undefined,
  }),

  // Refresh paths for the vendored model catalog (Req 9). These are deployment
  // options (env-driven), not admin-form settings, so they are intentionally NOT
  // part of the env:useOnlyEnvVars:ai target keys. The refresh jobs run ONLY when
  // the AI feature is enabled (app:aiEnabled) or ai:disabledReason is
  // catalog_stale, so a default (AI-off) install still performs zero external
  // communication.
  'ai:modelCatalogRefreshOnStartup': defineConfig<boolean>({
    envVarName: 'AI_MODEL_CATALOG_REFRESH_ON_STARTUP',
    defaultValue: true,
  }),
  // node-cron schedule expression. Defaults to a daily refresh so that once an
  // admin enables AI the catalog stays fresh automatically; set the env var to an
  // empty string to opt back out (e.g. air-gapped AI deployments). Gated like
  // the startup refresh, so this default never fires in a default (AI-off) install.
  'ai:modelCatalogRefreshCronSchedule': defineConfig<string>({
    envVarName: 'AI_MODEL_CATALOG_REFRESH_CRON_SCHEDULE',
    defaultValue: '0 4 * * *',
  }),

  // OpenTelemetry Settings
  'otel:enabled': defineConfig<boolean>({
    envVarName: 'OPENTELEMETRY_ENABLED',
    defaultValue: true,
  }),
  'otel:isAppSiteUrlHashed': defineConfig<boolean>({
    envVarName: 'OPENTELEMETRY_IS_APP_SITE_URL_HASHED',
    defaultValue: false,
  }),
  'otel:anonymizeInBestEffort': defineConfig<boolean>({
    envVarName: 'OPENTELEMETRY_ANONYMIZE_IN_BEST_EFFORT',
    defaultValue: false,
  }),
  'otel:serviceInstanceId': defineConfig<string | undefined>({
    envVarName: 'OPENTELEMETRY_SERVICE_INSTANCE_ID',
    envVarType: 'string',
    defaultValue: undefined,
  }),

  // News Settings
  'news:isDeliveryEnabled': defineConfig<boolean>({
    defaultValue: true,
  }),

  // S2S Messaging Pubsub Settings
  's2sMessagingPubsub:serverType': defineConfig<string | undefined>({
    envVarName: 'S2SMSG_PUBSUB_SERVER_TYPE',
    envVarType: 'string',
    defaultValue: undefined,
  }),
  's2sMessagingPubsub:nchan:publishPath': defineConfig<string>({
    envVarName: 'S2SMSG_PUBSUB_NCHAN_PUBLISH_PATH',
    defaultValue: '/pubsub',
  }),
  's2sMessagingPubsub:nchan:subscribePath': defineConfig<string>({
    envVarName: 'S2SMSG_PUBSUB_NCHAN_SUBSCRIBE_PATH',
    defaultValue: '/pubsub',
  }),
  's2sMessagingPubsub:nchan:channelId': defineConfig<string | undefined>({
    envVarName: 'S2SMSG_PUBSUB_NCHAN_CHANNEL_ID',
    envVarType: 'string',
    defaultValue: undefined,
  }),

  // S2C Messaging Pubsub Settings
  's2cMessagingPubsub:connectionsLimit': defineConfig<number>({
    envVarName: 'S2CMSG_PUBSUB_CONNECTIONS_LIMIT',
    defaultValue: 5000,
  }),
  's2cMessagingPubsub:connectionsLimitForAdmin': defineConfig<number>({
    envVarName: 'S2CMSG_PUBSUB_CONNECTIONS_LIMIT_FOR_ADMIN',
    defaultValue: 100,
  }),
  's2cMessagingPubsub:connectionsLimitForGuest': defineConfig<number>({
    envVarName: 'S2CMSG_PUBSUB_CONNECTIONS_LIMIT_FOR_GUEST',
    defaultValue: 2000,
  }),

  // Notification Settings
  'notification:owner-page:isEnabled': defineConfig<boolean>({
    defaultValue: false,
  }),
  'notification:group-page:isEnabled': defineConfig<boolean>({
    defaultValue: false,
  }),

  // External User Group Settings
  'external-user-group:ldap:groupMembershipAttributeType': defineConfig<string>(
    {
      defaultValue: 'DN',
    },
  ),
  'external-user-group:ldap:groupSearchBase': defineConfig<string | undefined>({
    defaultValue: undefined,
  }),
  'external-user-group:ldap:groupMembershipAttribute': defineConfig<
    string | undefined
  >({
    defaultValue: undefined,
  }),
  'external-user-group:ldap:groupChildGroupAttribute': defineConfig<
    string | undefined
  >({
    defaultValue: undefined,
  }),
  'external-user-group:ldap:autoGenerateUserOnGroupSync': defineConfig<boolean>(
    {
      defaultValue: false,
    },
  ),
  'external-user-group:ldap:preserveDeletedGroups': defineConfig<boolean>({
    defaultValue: false,
  }),
  'external-user-group:ldap:groupNameAttribute': defineConfig<
    string | undefined
  >({
    defaultValue: undefined,
  }),
  'external-user-group:ldap:groupDescriptionAttribute': defineConfig<
    string | undefined
  >({
    defaultValue: undefined,
  }),
  'external-user-group:keycloak:host': defineConfig<string | undefined>({
    defaultValue: undefined,
  }),
  'external-user-group:keycloak:groupRealm': defineConfig<string | undefined>({
    defaultValue: undefined,
  }),
  'external-user-group:keycloak:groupSyncClientRealm': defineConfig<
    string | undefined
  >({
    defaultValue: undefined,
  }),
  'external-user-group:keycloak:groupSyncClientID': defineConfig<
    string | undefined
  >({
    defaultValue: undefined,
  }),
  'external-user-group:keycloak:groupSyncClientSecret': defineConfig<
    string | undefined
  >({
    defaultValue: undefined,
    isSecret: true,
  }),
  'external-user-group:keycloak:autoGenerateUserOnGroupSync':
    defineConfig<boolean>({
      defaultValue: false,
    }),
  'external-user-group:keycloak:preserveDeletedGroups': defineConfig<boolean>({
    defaultValue: false,
  }),
  'external-user-group:keycloak:groupDescriptionAttribute': defineConfig<
    string | undefined
  >({
    defaultValue: undefined,
  }),

  // Control Flags for Env Vars
  'env:useOnlyEnvVars:app:attachmentFullTextSearch': defineConfig<boolean>({
    envVarName: 'ATTACHMENT_EXTRACTOR_USES_ONLY_ENV_VARS_FOR_SOME_OPTIONS',
    defaultValue: false,
  }),
  'env:useOnlyEnvVars:app:siteUrl': defineConfig<boolean>({
    envVarName: 'APP_SITE_URL_USES_ONLY_ENV_VARS',
    defaultValue: false,
  }),
  'env:useOnlyEnvVars:app:fileUploadType': defineConfig<boolean>({
    envVarName: 'FILE_UPLOAD_USES_ONLY_ENV_VAR_FOR_FILE_UPLOAD_TYPE',
    defaultValue: false,
  }),
  'env:useOnlyEnvVars:app:fileUploadRelayMode': defineConfig<boolean>({
    envVarName: 'FILE_UPLOAD_USES_ONLY_ENV_VARS_FOR_RELAY_MODE',
    defaultValue: false,
  }),
  'env:useOnlyEnvVars:security:passport-local': defineConfig<boolean>({
    envVarName: 'LOCAL_STRATEGY_USES_ONLY_ENV_VARS_FOR_SOME_OPTIONS',
    defaultValue: false,
  }),
  'env:useOnlyEnvVars:security:passport-saml': defineConfig<boolean>({
    envVarName: 'SAML_USES_ONLY_ENV_VARS_FOR_SOME_OPTIONS',
    defaultValue: false,
  }),
  'env:useOnlyEnvVars:aws': defineConfig<boolean>({
    envVarName: 'AWS_USES_ONLY_ENV_VARS_FOR_SOME_OPTIONS',
    defaultValue: false,
  }),
  'env:useOnlyEnvVars:gcs': defineConfig<boolean>({
    envVarName: 'GCS_USES_ONLY_ENV_VARS_FOR_SOME_OPTIONS',
    defaultValue: false,
  }),
  'env:useOnlyEnvVars:azure': defineConfig<boolean>({
    envVarName: 'AZURE_USES_ONLY_ENV_VARS_FOR_SOME_OPTIONS',
    defaultValue: false,
  }),
  'env:useOnlyEnvVars:ai': defineConfig<boolean>({
    envVarName: 'AI_USES_ONLY_ENV_VARS_FOR_SOME_OPTIONS',
    defaultValue: false,
  }),
  'app:bulkExportJobExpirationSeconds': defineConfig<number>({
    envVarName: 'BULK_EXPORT_JOB_EXPIRATION_SECONDS',
    defaultValue: 86400,
  }),
  'app:bulkExportDownloadExpirationSeconds': defineConfig<number>({
    envVarName: 'BULK_EXPORT_DOWNLOAD_EXPIRATION_SECONDS',
    defaultValue: 259200,
  }),
  'app:pageBulkExportJobCronSchedule': defineConfig<string>({
    envVarName: 'BULK_EXPORT_JOB_CRON_SCHEDULE',
    defaultValue: '*/10 * * * * *',
  }),
  'app:checkPageBulkExportJobInProgressCronSchedule': defineConfig<string>({
    envVarName: 'CHECK_PAGE_BULK_EXPORT_JOB_IN_PROGRESS_CRON_SCHEDULE',
    defaultValue: '*/3 * * * *',
  }),
  'app:pageBulkExportJobCleanUpCronSchedule': defineConfig<string>({
    envVarName: 'BULK_EXPORT_JOB_CLEAN_UP_CRON_SCHEDULE',
    defaultValue: '*/10 * * * *',
  }),
  'app:pageBulkExportParallelExecLimit': defineConfig<number>({
    envVarName: 'BULK_EXPORT_PARALLEL_EXEC_LIMIT',
    defaultValue: 5,
  }),
  'app:pageBulkExportPdfConverterUri': defineConfig<string | undefined>({
    envVarName: 'BULK_EXPORT_PDF_CONVERTER_URI',
    envVarType: 'string',
    defaultValue: undefined,
  }),
  'app:isBulkExportPagesEnabled': defineConfig<boolean>({
    envVarName: 'BULK_EXPORT_PAGES_ENABLED',
    defaultValue: true,
  }),
  'env:useOnlyEnvVars:app:isBulkExportPagesEnabled': defineConfig<boolean>({
    envVarName: 'BULK_EXPORT_PAGES_ENABLED_USES_ONLY_ENV_VARS',
    defaultValue: false,
  }),
  'app:bulkExportExternalImageAllowedHosts': defineConfig<string[]>({
    envVarName: 'BULK_EXPORT_EXTERNAL_IMAGE_ALLOWED_HOSTS',
    defaultValue: [],
  }),
  'env:useOnlyEnvVars:app:bulkExportExternalImageAllowedHosts':
    defineConfig<boolean>({
      envVarName: 'BULK_EXPORT_EXTERNAL_IMAGE_ALLOWED_HOSTS_USES_ONLY_ENV_VARS',
      defaultValue: false,
    }),
  'app:bulkExportExternalImageAllowPrivateAddresses': defineConfig<boolean>({
    envVarName: 'BULK_EXPORT_EXTERNAL_IMAGE_ALLOW_PRIVATE_ADDRESSES',
    defaultValue: false,
  }),
  'app:bulkExportExternalImageMaxBytes': defineConfig<number>({
    envVarName: 'BULK_EXPORT_EXTERNAL_IMAGE_MAX_BYTES',
    defaultValue: 10 * 1024 * 1024,
  }),
  'app:bulkExportExternalImageMaxTotalBytes': defineConfig<number>({
    envVarName: 'BULK_EXPORT_EXTERNAL_IMAGE_MAX_TOTAL_BYTES',
    defaultValue: 1024 * 1024 * 1024,
  }),
  'app:bulkExportExternalImageMaxCount': defineConfig<number>({
    envVarName: 'BULK_EXPORT_EXTERNAL_IMAGE_MAX_COUNT',
    defaultValue: 2000,
  }),
  'app:bulkExportExternalImageTimeoutMs': defineConfig<number>({
    envVarName: 'BULK_EXPORT_EXTERNAL_IMAGE_TIMEOUT_MS',
    defaultValue: 30000,
  }),

  // Access Token Settings
  'accessToken:deletionCronExpression': defineConfig<string>({
    envVarName: 'ACCESS_TOKEN_DELETION_CRON_EXPRESSION',
    defaultValue: '0 15 * * *',
  }),

  // Backlinks Settings
  'backlinks:drainIntervalMs': defineConfig<number>({
    envVarName: 'BACKLINKS_DRAIN_INTERVAL_MS',
    defaultValue: 1000,
  }),
  // Share of the event loop the backlinks queue may occupy. A percent integer, not a fraction:
  // numeric env vars go through a bare parseInt, which would read 0.2 as 0.
  'backlinks:dutyCyclePercent': defineConfig<number>({
    envVarName: 'BACKLINKS_DUTY_CYCLE_PERCENT',
    defaultValue: 20,
  }),
  // Pacing of the backfill of pre-existing pages, separate from the live queue's above. design.md
  // (PageLinkBackfillCron) records how the defaults were chosen.
  'backlinks:backfillDutyCyclePercent': defineConfig<number>({
    envVarName: 'BACKLINKS_BACKFILL_DUTY_CYCLE_PERCENT',
    defaultValue: 25,
  }),
  // Floor on the interval between backfilled pages, bounding a run's database operation rate.
  'backlinks:backfillMaxPagesPerSecond': defineConfig<number>({
    envVarName: 'BACKLINKS_BACKFILL_MAX_PAGES_PER_SECOND',
    defaultValue: 20,
  }),
  // Bodies larger than this (UTF-8 KiB) are skipped by the backfill rather than parsed.
  'backlinks:backfillMaxBodyKiB': defineConfig<number>({
    envVarName: 'BACKLINKS_BACKFILL_MAX_BODY_KIB',
    defaultValue: 160,
  }),

  // Change Proposal Settings
  // null means "not checked" / "never expires". The settings screen stores 0
  // (not null) to clear a limit, because a stored null falls back to the
  // default here and would bring the operation cap back.
  'app:changeProposalEnabled': defineConfig<boolean>({
    envVarName: 'CHANGE_PROPOSAL_ENABLED',
    defaultValue: true,
  }),
  'app:changeProposalReviewersEnabled': defineConfig<boolean>({
    envVarName: 'CHANGE_PROPOSAL_REVIEWERS_ENABLED',
    defaultValue: false,
  }),
  'changeProposal:isEditEnabled': defineConfig<boolean>({
    envVarName: 'CHANGE_PROPOSAL_IS_EDIT_ENABLED',
    defaultValue: true,
  }),
  'changeProposal:isCreateEnabled': defineConfig<boolean>({
    envVarName: 'CHANGE_PROPOSAL_IS_CREATE_ENABLED',
    defaultValue: true,
  }),
  'changeProposal:isMoveEnabled': defineConfig<boolean>({
    envVarName: 'CHANGE_PROPOSAL_IS_MOVE_ENABLED',
    defaultValue: true,
  }),
  'changeProposal:autoApplyPolicy': defineConfig<AutoApplyPolicy>({
    envVarName: 'CHANGE_PROPOSAL_AUTO_APPLY_POLICY',
    defaultValue: 'none',
  }),
  'changeProposal:maxOperationsPerProposal': defineConfig<number | null>({
    envVarName: 'CHANGE_PROPOSAL_MAX_OPERATIONS_PER_PROPOSAL',
    defaultValue: 50,
  }),
  'changeProposal:maxProposalsPerUserPerDay': defineConfig<number | null>({
    envVarName: 'CHANGE_PROPOSAL_MAX_PROPOSALS_PER_USER_PER_DAY',
    envVarType: 'number',
    defaultValue: null,
  }),
  'changeProposal:pendingExpirationSeconds': defineConfig<number | null>({
    envVarName: 'CHANGE_PROPOSAL_PENDING_EXPIRATION_SECONDS',
    defaultValue: 30 * 24 * 60 * 60,
  }),
  'changeProposal:maintenanceCronSchedule': defineConfig<string>({
    envVarName: 'CHANGE_PROPOSAL_MAINTENANCE_CRON_SCHEDULE',
    defaultValue: '*/10 * * * *',
  }),
  'changeProposal:perPageNotificationsEnabled': defineConfig<boolean>({
    envVarName: 'CHANGE_PROPOSAL_PER_PAGE_NOTIFICATIONS_ENABLED',
    defaultValue: false,
  }),
  'env:useOnlyEnvVars:changeProposal': defineConfig<boolean>({
    envVarName: 'CHANGE_PROPOSAL_USES_ONLY_ENV_VARS',
    defaultValue: false,
  }),
} as const;

export type ConfigValues = {
  [K in ConfigKey]: (typeof CONFIG_DEFINITIONS)[K] extends ConfigDefinition<
    infer T
  >
    ? T
    : never;
};

// Define groups of settings that use only environment variables
export interface EnvOnlyGroup {
  controlKey: ConfigKey;
  targetKeys: ConfigKey[];
}

export const ENV_ONLY_GROUPS: EnvOnlyGroup[] = [
  {
    controlKey: 'env:useOnlyEnvVars:app:attachmentFullTextSearch',
    targetKeys: [
      'app:attachmentFullTextSearch:extractorUri',
      'app:attachmentFullTextSearch:extractorToken',
      'app:attachmentFullTextSearch:timeoutMs',
      'app:attachmentFullTextSearch:maxFileSizeBytes',
    ],
  },
  {
    controlKey: 'env:useOnlyEnvVars:app:bulkExportExternalImageAllowedHosts',
    targetKeys: ['app:bulkExportExternalImageAllowedHosts'],
  },
  {
    controlKey: 'env:useOnlyEnvVars:app:siteUrl',
    targetKeys: ['app:siteUrl'],
  },
  {
    controlKey: 'env:useOnlyEnvVars:app:fileUploadType',
    targetKeys: ['app:fileUploadType'],
  },
  {
    controlKey: 'env:useOnlyEnvVars:app:fileUploadRelayMode',
    targetKeys: [
      'aws:referenceFileWithRelayMode',
      'gcs:referenceFileWithRelayMode',
      'azure:referenceFileWithRelayMode',
    ],
  },
  {
    controlKey: 'env:useOnlyEnvVars:security:passport-local',
    targetKeys: ['security:passport-local:isEnabled'],
  },
  {
    controlKey: 'env:useOnlyEnvVars:security:passport-saml',
    targetKeys: [
      'security:passport-saml:isEnabled',
      'security:passport-saml:entryPoint',
      'security:passport-saml:issuer',
      'security:passport-saml:cert',
    ],
  },
  {
    controlKey: 'env:useOnlyEnvVars:aws',
    targetKeys: [
      'aws:s3Bucket',
      'aws:s3Region',
      'aws:s3AccessKeyId',
      'aws:s3SecretAccessKey',
      'aws:s3CustomEndpoint',
      'aws:lifetimeSecForTemporaryUrl',
      'aws:s3ObjectCannedACL',
    ],
  },
  {
    controlKey: 'env:useOnlyEnvVars:gcs',
    targetKeys: [
      'gcs:apiKeyJsonPath',
      'gcs:bucket',
      'gcs:uploadNamespace',
      'gcs:lifetimeSecForTemporaryUrl',
    ],
  },
  {
    controlKey: 'env:useOnlyEnvVars:azure',
    targetKeys: [
      'azure:tenantId',
      'azure:clientId',
      'azure:clientSecret',
      'azure:storageAccountName',
      'azure:storageContainerName',
      'azure:lifetimeSecForTemporaryUrl',
    ],
  },
  {
    // AI settings: the enable toggle, the two provider connection keys and the
    // two usage-metering keys. app:aiEnabled uses the app: prefix but is fixed
    // together with the ai:* keys as a single AI configuration unit.
    //
    // ai:allowedModels is deliberately NOT in this group: env-only mode locks
    // only the connection settings (credentials / endpoints / enable state),
    // while model settings stay editable from the admin UI (R5.2 / R5.3).
    controlKey: 'env:useOnlyEnvVars:ai',
    targetKeys: [
      'app:aiEnabled',
      'ai:providers',
      'ai:providerApiKeys',
      'ai:usageBaseModel',
      'ai:disabledReason',
    ],
  },
  {
    // The keys the admin settings screen edits. The expiry and the cron
    // schedule are left out: no screen writes them.
    controlKey: 'env:useOnlyEnvVars:changeProposal',
    targetKeys: [
      'app:changeProposalEnabled',
      'changeProposal:isEditEnabled',
      'changeProposal:isCreateEnabled',
      'changeProposal:isMoveEnabled',
      'changeProposal:autoApplyPolicy',
      'changeProposal:maxOperationsPerProposal',
      'changeProposal:maxProposalsPerUserPerDay',
      'changeProposal:perPageNotificationsEnabled',
    ],
  },
];
