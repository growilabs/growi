import type {
  FileUploadFormValues,
  FileUploadType,
} from './FileUploadSetting.types';

type RelayModeFieldName = Extract<
  keyof FileUploadFormValues,
  `${string}ReferenceFileWithRelayMode`
>;

/** The form field for the file delivery method of each storage that has one. */
export const RELAY_MODE_FIELD_NAMES: Partial<
  Record<FileUploadType, RelayModeFieldName>
> = {
  aws: 's3ReferenceFileWithRelayMode',
  gcs: 'gcsReferenceFileWithRelayMode',
  azure: 'azureReferenceFileWithRelayMode',
};
