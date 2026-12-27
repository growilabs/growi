import { ConfigSource } from '@growi/core/dist/interfaces';

import { configManager } from '~/server/service/config-manager';

/**
 * The file upload settings as the admin form shows them. Reading and saving
 * them both answer with this, so the form looks the same after either.
 *
 * GCS and Azure have separate columns for the database and the environment
 * variables, so their values are not merged; AWS shows the value in effect.
 */
export const getFileUploadSettingParams = () => ({
  fileUploadType: configManager.getConfig('app:fileUploadType'),
  envFileUploadType: configManager.getConfig(
    'app:fileUploadType',
    ConfigSource.env,
  ),
  useOnlyEnvVarForFileUploadType: configManager.getConfig(
    'env:useOnlyEnvVars:app:fileUploadType',
  ),
  useOnlyEnvVarsForRelayMode: configManager.getConfig(
    'env:useOnlyEnvVars:app:fileUploadRelayMode',
  ),

  awsUseOnlyEnvVars: configManager.getConfig('env:useOnlyEnvVars:aws'),
  s3Region: configManager.getConfig('aws:s3Region'),
  s3CustomEndpoint: configManager.getConfig('aws:s3CustomEndpoint'),
  s3Bucket: configManager.getConfig('aws:s3Bucket'),
  s3AccessKeyId: configManager.getConfig('aws:s3AccessKeyId'),
  s3ReferenceFileWithRelayMode: configManager.getConfig(
    'aws:referenceFileWithRelayMode',
  ),

  gcsUseOnlyEnvVars: configManager.getConfig('env:useOnlyEnvVars:gcs'),
  gcsApiKeyJsonPath: configManager.getConfig(
    'gcs:apiKeyJsonPath',
    ConfigSource.db,
  ),
  gcsBucket: configManager.getConfig('gcs:bucket', ConfigSource.db),
  gcsUploadNamespace: configManager.getConfig(
    'gcs:uploadNamespace',
    ConfigSource.db,
  ),
  gcsReferenceFileWithRelayMode: configManager.getConfig(
    'gcs:referenceFileWithRelayMode',
  ),

  envGcsApiKeyJsonPath: configManager.getConfig(
    'gcs:apiKeyJsonPath',
    ConfigSource.env,
  ),
  envGcsBucket: configManager.getConfig('gcs:bucket', ConfigSource.env),
  envGcsUploadNamespace: configManager.getConfig(
    'gcs:uploadNamespace',
    ConfigSource.env,
  ),

  azureUseOnlyEnvVars: configManager.getConfig('env:useOnlyEnvVars:azure'),
  azureTenantId: configManager.getConfig('azure:tenantId', ConfigSource.db),
  azureClientId: configManager.getConfig('azure:clientId', ConfigSource.db),
  azureClientSecret: configManager.getConfig(
    'azure:clientSecret',
    ConfigSource.db,
  ),
  azureStorageAccountName: configManager.getConfig(
    'azure:storageAccountName',
    ConfigSource.db,
  ),
  azureStorageContainerName: configManager.getConfig(
    'azure:storageContainerName',
    ConfigSource.db,
  ),
  azureReferenceFileWithRelayMode: configManager.getConfig(
    'azure:referenceFileWithRelayMode',
  ),

  envAzureTenantId: configManager.getConfig('azure:tenantId', ConfigSource.env),
  envAzureClientId: configManager.getConfig('azure:clientId', ConfigSource.env),
  envAzureClientSecret: configManager.getConfig(
    'azure:clientSecret',
    ConfigSource.env,
  ),
  envAzureStorageAccountName: configManager.getConfig(
    'azure:storageAccountName',
    ConfigSource.env,
  ),
  envAzureStorageContainerName: configManager.getConfig(
    'azure:storageContainerName',
    ConfigSource.env,
  ),
});
