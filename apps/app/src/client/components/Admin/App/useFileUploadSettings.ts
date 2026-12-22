import { useEffect, useState } from 'react';
import type { FieldNamesMarkedBoolean } from 'react-hook-form';

import { apiv3Get, apiv3Put } from '~/client/util/apiv3-client';

import type {
  FileUploadFormValues,
  FileUploadSettingsData,
  FileUploadType,
} from './FileUploadSetting.types';

type UseFileUploadSettingsReturn = {
  data: FileUploadSettingsData | null;
  isLoading: boolean;
  error: Error | null;
  updateSettings: (
    formData: FileUploadFormValues,
    dirtyFields: FieldNamesMarkedBoolean<FileUploadFormValues>,
  ) => Promise<FileUploadSettingsData>;
};

const OPTIONAL_FIELDS: Partial<
  Record<FileUploadType, readonly (keyof FileUploadFormValues)[]>
> = {
  aws: ['s3CustomEndpoint', 's3AccessKeyId', 's3SecretAccessKey'],
  gcs: ['gcsApiKeyJsonPath', 'gcsBucket', 'gcsUploadNamespace'],
  azure: [
    'azureTenantId',
    'azureClientId',
    'azureClientSecret',
    'azureStorageAccountName',
    'azureStorageContainerName',
  ],
};

export const toSettingsData = (
  // biome-ignore lint/suspicious/noExplicitAny: the API client is untyped
  params: Record<string, any>,
): FileUploadSettingsData => ({
  // File upload type
  fileUploadType: params.useOnlyEnvVarForFileUploadType
    ? params.envFileUploadType
    : params.fileUploadType,
  isFixedFileUploadByEnvVar: params.useOnlyEnvVarForFileUploadType || false,
  envFileUploadType: params.envFileUploadType,

  // AWS S3
  awsUseOnlyEnvVars: params.awsUseOnlyEnvVars || false,
  s3Region: params.s3Region || '',
  s3CustomEndpoint: params.s3CustomEndpoint || '',
  s3Bucket: params.s3Bucket || '',
  s3AccessKeyId: params.s3AccessKeyId || '',
  s3SecretAccessKey: params.s3SecretAccessKey || '',
  s3ReferenceFileWithRelayMode: params.s3ReferenceFileWithRelayMode || false,

  // GCS
  gcsApiKeyJsonPath: params.gcsApiKeyJsonPath || '',
  gcsBucket: params.gcsBucket || '',
  gcsUploadNamespace: params.gcsUploadNamespace || '',
  gcsReferenceFileWithRelayMode: params.gcsReferenceFileWithRelayMode || false,
  gcsUseOnlyEnvVars: params.gcsUseOnlyEnvVars || false,
  envGcsApiKeyJsonPath: params.envGcsApiKeyJsonPath,
  envGcsBucket: params.envGcsBucket,
  envGcsUploadNamespace: params.envGcsUploadNamespace,

  // Azure
  azureTenantId: params.azureTenantId || '',
  azureClientId: params.azureClientId || '',
  azureClientSecret: params.azureClientSecret || '',
  azureStorageAccountName: params.azureStorageAccountName || '',
  azureStorageContainerName: params.azureStorageContainerName || '',
  azureReferenceFileWithRelayMode:
    params.azureReferenceFileWithRelayMode || false,
  azureUseOnlyEnvVars: params.azureUseOnlyEnvVars || false,
  envAzureTenantId: params.envAzureTenantId,
  envAzureClientId: params.envAzureClientId,
  envAzureClientSecret: params.envAzureClientSecret,
  envAzureStorageAccountName: params.envAzureStorageAccountName,
  envAzureStorageContainerName: params.envAzureStorageContainerName,
});

export function useFileUploadSettings(): UseFileUploadSettingsReturn {
  const [data, setData] = useState<FileUploadSettingsData | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<Error | null>(null);

  useEffect(() => {
    const fetchData = async () => {
      try {
        const response = await apiv3Get('/app-settings/');
        setData(toSettingsData(response.data.appSettingsParams));
      } catch (err) {
        setError(
          err instanceof Error ? err : new Error('Failed to fetch settings'),
        );
      } finally {
        setIsLoading(false);
      }
    };

    fetchData();
  }, []);

  const updateSettings = async (
    formData: FileUploadFormValues,
    dirtyFields: FieldNamesMarkedBoolean<FileUploadFormValues>,
  ): Promise<FileUploadSettingsData> => {
    const { fileUploadType } = formData;

    const requestParams: Record<string, any> = {
      fileUploadType,
    };

    if (fileUploadType === 'aws') {
      // The API requires these two on every save.
      requestParams.s3Region = formData.s3Region;
      requestParams.s3Bucket = formData.s3Bucket;
      requestParams.s3ReferenceFileWithRelayMode =
        formData.s3ReferenceFileWithRelayMode;
    }
    if (fileUploadType === 'gcs') {
      requestParams.gcsReferenceFileWithRelayMode =
        formData.gcsReferenceFileWithRelayMode;
    }
    if (fileUploadType === 'azure') {
      requestParams.azureReferenceFileWithRelayMode =
        formData.azureReferenceFileWithRelayMode;
    }

    // Sent only when changed: an untouched field may show the value of an
    // environment variable, which sending it would store.
    for (const field of OPTIONAL_FIELDS[fileUploadType] ?? []) {
      if (dirtyFields[field]) {
        requestParams[field] = formData[field];
      }
    }

    const response = await apiv3Put(
      '/app-settings/file-upload-setting',
      requestParams,
    );
    const saved = toSettingsData(response.data.responseParams);
    setData(saved);
    return saved;
  };

  return {
    data,
    isLoading,
    error,
    updateSettings,
  };
}
