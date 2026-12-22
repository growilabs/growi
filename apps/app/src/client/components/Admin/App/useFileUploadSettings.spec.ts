import { describe, expect, it } from 'vitest';

import { toSettingsData } from './useFileUploadSettings';

describe('useFileUploadSettings - fileUploadType selection with useOnlyEnvVarForFileUploadType', () => {
  it('should use envFileUploadType when useOnlyEnvVarForFileUploadType is true', () => {
    const appSettingsParams = {
      fileUploadType: 'local',
      envFileUploadType: 'aws',
      useOnlyEnvVarForFileUploadType: true,
    };

    const settingsData = toSettingsData(appSettingsParams);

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

    const settingsData = toSettingsData(appSettingsParams);

    expect(settingsData.fileUploadType).toBe('gcs');
    expect(settingsData.isFixedFileUploadByEnvVar).toBe(false);
    expect(settingsData.envFileUploadType).toBe('aws');
  });

  it('should use fileUploadType when useOnlyEnvVarForFileUploadType is undefined', () => {
    const appSettingsParams = {
      fileUploadType: 'azure',
      envFileUploadType: 'aws',
    };

    const settingsData = toSettingsData(appSettingsParams);

    expect(settingsData.fileUploadType).toBe('azure');
    expect(settingsData.isFixedFileUploadByEnvVar).toBe(false);
  });

  it('should prioritize envFileUploadType over fileUploadType when env var is enforced', () => {
    const appSettingsParams = {
      fileUploadType: 'local',
      envFileUploadType: 'gcs',
      useOnlyEnvVarForFileUploadType: true,
    };

    const settingsData = toSettingsData(appSettingsParams);

    // Even though DB has 'local', env var 'gcs' should be used
    expect(settingsData.fileUploadType).toBe('gcs');
    expect(settingsData.isFixedFileUploadByEnvVar).toBe(true);
  });
});
