import { describe, expect, it } from 'vitest';

import type {
  FileUploadFormValues,
  FileUploadSettingsData,
} from './FileUploadSetting.types';

/**
 * Helper function to build settings data (mimics useFileUploadSettings fetchData logic)
 */
function buildSettingsData(
  appSettingsParams: Record<string, any>,
): FileUploadSettingsData {
  return {
    // File upload type
    fileUploadType: appSettingsParams.useOnlyEnvVarForFileUploadType
      ? appSettingsParams.envFileUploadType
      : appSettingsParams.fileUploadType,
    isFixedFileUploadByEnvVar:
      appSettingsParams.useOnlyEnvVarForFileUploadType || false,
    envFileUploadType: appSettingsParams.envFileUploadType,

    // AWS S3
    awsUseOnlyEnvVars: appSettingsParams.awsUseOnlyEnvVars || false,
    s3Region: appSettingsParams.s3Region || '',
    s3CustomEndpoint: appSettingsParams.s3CustomEndpoint || '',
    s3Bucket: appSettingsParams.s3Bucket || '',
    s3AccessKeyId: appSettingsParams.s3AccessKeyId || '',
    s3SecretAccessKey: appSettingsParams.s3SecretAccessKey || '',
    s3ReferenceFileWithRelayMode:
      appSettingsParams.s3ReferenceFileWithRelayMode || false,

    // GCS
    gcsApiKeyJsonPath: appSettingsParams.gcsApiKeyJsonPath || '',
    gcsBucket: appSettingsParams.gcsBucket || '',
    gcsUploadNamespace: appSettingsParams.gcsUploadNamespace || '',
    gcsReferenceFileWithRelayMode:
      appSettingsParams.gcsReferenceFileWithRelayMode || false,
    gcsUseOnlyEnvVars: appSettingsParams.gcsUseOnlyEnvVars || false,
    envGcsApiKeyJsonPath: appSettingsParams.envGcsApiKeyJsonPath,
    envGcsBucket: appSettingsParams.envGcsBucket,
    envGcsUploadNamespace: appSettingsParams.envGcsUploadNamespace,

    // Azure
    azureTenantId: appSettingsParams.azureTenantId || '',
    azureClientId: appSettingsParams.azureClientId || '',
    azureClientSecret: appSettingsParams.azureClientSecret || '',
    azureStorageAccountName: appSettingsParams.azureStorageAccountName || '',
    azureStorageContainerName:
      appSettingsParams.azureStorageContainerName || '',
    azureReferenceFileWithRelayMode:
      appSettingsParams.azureReferenceFileWithRelayMode || false,
    azureUseOnlyEnvVars: appSettingsParams.azureUseOnlyEnvVars || false,
    envAzureTenantId: appSettingsParams.envAzureTenantId,
    envAzureClientId: appSettingsParams.envAzureClientId,
    envAzureClientSecret: appSettingsParams.envAzureClientSecret,
    envAzureStorageAccountName: appSettingsParams.envAzureStorageAccountName,
    envAzureStorageContainerName:
      appSettingsParams.envAzureStorageContainerName,
  };
}

describe('useFileUploadSettings - fileUploadType selection with useOnlyEnvVarForFileUploadType', () => {
  it('should use envFileUploadType when useOnlyEnvVarForFileUploadType is true', () => {
    const appSettingsParams = {
      fileUploadType: 'local',
      envFileUploadType: 'aws',
      useOnlyEnvVarForFileUploadType: true,
    };

    const settingsData = buildSettingsData(appSettingsParams);

    expect(settingsData.fileUploadType).toBe('aws');
    expect(settingsData.isFixedFileUploadByEnvVar).toBe(true);
    expect(settingsData.envFileUploadType).toBe('aws');
  });

  it('should use fileUploadType when useOnlyEnvVarForFileUploadType is false', () => {
    const appSettingsParams = {
      fileUploadType: 'gcs',
      envFileUploadType: 'aws',
      useOnlyEnvVarForFileUploadType: false,
    };

    const settingsData = buildSettingsData(appSettingsParams);

    expect(settingsData.fileUploadType).toBe('gcs');
    expect(settingsData.isFixedFileUploadByEnvVar).toBe(false);
    expect(settingsData.envFileUploadType).toBe('aws');
  });

  it('should use fileUploadType when useOnlyEnvVarForFileUploadType is undefined', () => {
    const appSettingsParams = {
      fileUploadType: 'azure',
      envFileUploadType: 'aws',
    };

    const settingsData = buildSettingsData(appSettingsParams);

    expect(settingsData.fileUploadType).toBe('azure');
    expect(settingsData.isFixedFileUploadByEnvVar).toBe(false);
  });

  it('should prioritize envFileUploadType over fileUploadType when env var is enforced', () => {
    const appSettingsParams = {
      fileUploadType: 'local',
      envFileUploadType: 'gcs',
      useOnlyEnvVarForFileUploadType: true,
    };

    const settingsData = buildSettingsData(appSettingsParams);

    // Even though DB has 'local', env var 'gcs' should be used
    expect(settingsData.fileUploadType).toBe('gcs');
    expect(settingsData.isFixedFileUploadByEnvVar).toBe(true);
  });
});
