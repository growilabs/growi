# Storage configuration from environment variables

AWS S3, GCS, and Azure can use either administrator-managed database settings or environment-only settings. By default, database values take precedence over environment values. Enabling the corresponding flag makes the provider settings resolve only from environment variables and defaults, even if database values already exist.

- AWS S3: `AWS_USES_ONLY_ENV_VARS_FOR_SOME_OPTIONS=true`
- GCS: `GCS_USES_ONLY_ENV_VARS_FOR_SOME_OPTIONS=true`
- Azure: `AZURE_USES_ONLY_ENV_VARS_FOR_SOME_OPTIONS=true`

In environment-only mode, the provider's connection settings are read-only in the admin form and the file-upload settings API does not write overrides for them. The file delivery method is not part of these flags; it has [a flag of its own](#file-delivery-method). Disabling the flag restores database-first resolution; existing database settings are retained.

## AWS S3

The AWS flag controls these environment variables:

- `S3_BUCKET` (default: `growi`)
- `S3_REGION` (default: `ap-northeast-1`)
- `S3_ACCESS_KEY_ID`
- `S3_SECRET_ACCESS_KEY`
- `S3_CUSTOM_ENDPOINT`
- `S3_LIFETIME_SEC_FOR_TEMPORARY_URL` (default: `120`)
- `S3_OBJECT_ACL`

When access credentials are omitted, the S3 client uses the AWS SDK's default credential provider chain. Set a bucket and region appropriate for the deployment before enabling environment-only mode.

## GCS

The GCS flag controls `GCS_API_KEY_JSON_PATH`, `GCS_BUCKET`, `GCS_UPLOAD_NAMESPACE`, and `GCS_LIFETIME_SEC_FOR_TEMPORARY_URL`.

## Azure

The Azure flag controls `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`, `AZURE_STORAGE_ACCOUNT_NAME`, `AZURE_STORAGE_CONTAINER_NAME`, and `AZURE_LIFETIME_SEC_FOR_TEMPORARY_URL`.

## File delivery method

GROWI delivers attachments in one of two ways: it redirects the browser to a signed URL of the storage, or it relays the file through the GROWI server. To fix this choice, set `FILE_UPLOAD_USES_ONLY_ENV_VARS_FOR_RELAY_MODE=true` (default: `false`). This single flag covers all three providers, and each provider's method comes from its own variable:

- AWS S3: `S3_REFERENCE_FILE_WITH_RELAY_MODE`
- GCS: `GCS_REFERENCE_FILE_WITH_RELAY_MODE`
- Azure: `AZURE_REFERENCE_FILE_WITH_RELAY_MODE`

`true` means relay. `false`, the default, means redirect.

While the flag is enabled, the delivery method cannot be changed in the admin form, and the file-upload settings API refuses a request that contains one (409) without saving anything. The value stored in the database is kept and takes effect again when the flag is disabled.

This flag and the provider flags above are independent. For example, you can fix the delivery method while administrators keep configuring their own bucket, or fix the bucket while administrators choose the delivery method.

### Upgrading from a version without this flag

Earlier versions fixed the delivery method together with the provider's other settings: GCS from v8.0.2, AWS S3 and Azure from v8.0.8. If you enable only a provider flag, upgrading makes a delivery method stored in the database take effect again. A provider for which relay is stored goes back to relaying files. Likewise, if the environment variable selects relay but redirect is stored, browsers are redirected to signed URLs of the storage. Administrators can also change the method in the admin form. To keep the method fixed by environment variables, set `FILE_UPLOAD_USES_ONLY_ENV_VARS_FOR_RELAY_MODE=true` when you upgrade.

## Storage provider selection

These flags control provider-specific settings. To also fix the selected storage provider, set `FILE_UPLOAD_USES_ONLY_ENV_VAR_FOR_FILE_UPLOAD_TYPE=true` and set `FILE_UPLOAD` to the desired provider.
