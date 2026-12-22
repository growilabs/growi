import {
  SCOPE,
  toNonBlankString,
  toNonBlankStringOrUndefined,
} from '@growi/core/dist/interfaces';
import { ErrorV3 } from '@growi/core/dist/models';
import type { RequestHandler, Router } from 'express';
import express from 'express';
import { body } from 'express-validator';

import { SupportedAction } from '~/interfaces/activity';
import type Crowi from '~/server/crowi';
import { accessTokenParser } from '~/server/middlewares/access-token-parser';
import adminRequiredFactory from '~/server/middlewares/admin-required';
import loginRequiredFactory from '~/server/middlewares/login-required';
import { configManager } from '~/server/service/config-manager';
import type { ConfigKey } from '~/server/service/config-manager/config-definition';
import { getTranslation } from '~/server/service/i18next';
import loggerFactory from '~/utils/logger';

import { generateAddActivityMiddleware } from '../../../middlewares/add-activity';
import { apiV3FormValidator } from '../../../middlewares/apiv3-form-validator';
import type { ApiV3Response } from '../interfaces/apiv3-response';
import { getFileUploadSettingParams } from './file-upload-setting-params';

const logger = loggerFactory(
  'growi:routes:apiv3:app-settings:file-upload-setting',
);

const router = express.Router();

const RELAY_MODE_FIELDS = [
  {
    storage: 'aws',
    configKey: 'aws:referenceFileWithRelayMode',
    bodyKey: 's3ReferenceFileWithRelayMode',
  },
  {
    storage: 'gcs',
    configKey: 'gcs:referenceFileWithRelayMode',
    bodyKey: 'gcsReferenceFileWithRelayMode',
  },
  {
    storage: 'azure',
    configKey: 'azure:referenceFileWithRelayMode',
    bodyKey: 'azureReferenceFileWithRelayMode',
  },
] as const;

// Runs after addActivity and before the validators, so the refused attempt is
// audited and no part of the body is checked or saved.
const refuseRelayModeWhileLockedByEnvVar: RequestHandler = (
  req,
  res: ApiV3Response,
  next,
) => {
  if (
    RELAY_MODE_FIELDS.some(({ bodyKey }) => req.body[bodyKey] != null) &&
    configManager.getConfig('env:useOnlyEnvVars:app:fileUploadRelayMode')
  ) {
    return res.apiv3Err(
      new ErrorV3(
        'The file delivery method is fixed by an environment variable and cannot be changed here',
        'config_locked_by_env_vars',
      ),
      409,
    );
  }
  return next();
};

const validator = {
  fileUploadSetting: [
    body('fileUploadType').isIn(['aws', 'gcs', 'local', 'gridfs', 'azure']),
    body('gcsApiKeyJsonPath').optional(),
    body('gcsBucket').optional(),
    body('gcsUploadNamespace').optional(),
    body('gcsReferenceFileWithRelayMode')
      .if((value) => value != null)
      .isBoolean(),
    body('s3Bucket').optional(),
    body('s3Region')
      .optional()
      .if((value) => value !== '' && value != null)
      .custom(async (value) => {
        const { t } = await getTranslation();
        if (!/^[a-z]+-[a-z]+-\d+$/.test(value)) {
          throw new Error(t('validation.aws_region'));
        }
        return true;
      }),
    body('s3CustomEndpoint')
      .optional()
      .if((value) => value !== '' && value != null)
      .custom(async (value) => {
        const { t } = await getTranslation();
        if (!/^(https?:\/\/[^/]+|)$/.test(value)) {
          throw new Error(t('validation.aws_custom_endpoint'));
        }
        return true;
      }),
    body('s3AccessKeyId')
      .optional()
      .if((value) => value !== '' && value != null)
      .matches(/^[\da-zA-Z]+$/),
    body('s3SecretAccessKey').optional(),
    body('s3ReferenceFileWithRelayMode')
      .if((value) => value != null)
      .isBoolean(),
    body('azureTenantId').optional(),
    body('azureClientId').optional(),
    body('azureClientSecret').optional(),
    body('azureStorageAccountName').optional(),
    body('azureStorageStorageName').optional(),
    body('azureReferenceFileWithRelayMode')
      .if((value) => value != null)
      .isBoolean(),
  ],
};

/**
 * Save the settings that may be left empty. The admin form sends only the ones
 * the administrator changed, so a missing value keeps the saved one; only a
 * blank value removes it.
 */
const updateOptionalSettings = async (
  requested: Partial<Record<ConfigKey, string | null>>,
): Promise<void> => {
  const updates = Object.fromEntries(
    Object.entries(requested)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => [key, toNonBlankStringOrUndefined(value)]),
  );
  await configManager.updateConfigs(updates, {
    skipPubsub: true,
    removeIfUndefined: true,
  });
};

/**
 * @swagger
 *
 *    /app-settings/file-upload-settings:
 *      put:
 *        tags: [AppSettings]
 *        security:
 *          - cookieAuth: []
 *        summary: /app-settings/file-upload-setting
 *        description: Update fileUploadSetting. An optional setting missing from the request keeps its saved value; a blank value removes it.
 *        requestBody:
 *          required: true
 *          content:
 *            application/json:
 *              schema:
 *                $ref: '#/components/schemas/FileUploadSettingParams'
 *        responses:
 *          200:
 *            description: Succeeded to update fileUploadSetting
 *            content:
 *              application/json:
 *                schema:
 *                  type: object
 *                  properties:
 *                    responseParams:
 *                      type: object
 *                      $ref: '#/components/schemas/FileUploadSettingParams'
 *          409:
 *            description: The file delivery method is fixed by an environment variable. Nothing was saved
 */
export const setup = (crowi: Crowi): Router => {
  const loginRequiredStrictly = loginRequiredFactory(crowi);
  const adminRequired = adminRequiredFactory(crowi);
  const addActivity = generateAddActivityMiddleware();

  const activityEvent = crowi.events.activity;

  router.put(
    '/',
    accessTokenParser([SCOPE.WRITE.ADMIN.APP]),
    loginRequiredStrictly,
    adminRequired,
    addActivity,
    refuseRelayModeWhileLockedByEnvVar,
    validator.fileUploadSetting,
    apiV3FormValidator,
    async (req, res) => {
      const { fileUploadType } = req.body;

      const isEnvOnlyStorage =
        (fileUploadType === 'aws' &&
          configManager.getConfig('env:useOnlyEnvVars:aws')) ||
        (fileUploadType === 'gcs' &&
          configManager.getConfig('env:useOnlyEnvVars:gcs')) ||
        (fileUploadType === 'azure' &&
          configManager.getConfig('env:useOnlyEnvVars:azure'));

      if (
        fileUploadType === 'local' ||
        fileUploadType === 'gridfs' ||
        isEnvOnlyStorage
      ) {
        try {
          await configManager.updateConfigs(
            {
              'app:fileUploadType': fileUploadType,
            },
            { skipPubsub: true },
          );
        } catch (err) {
          const msg = `Error occurred in updating ${fileUploadType} settings: ${err.message}`;
          logger.error('Error', err);
          return res.apiv3Err(new ErrorV3(msg, 'update-fileUploadType-failed'));
        }
      }

      if (fileUploadType === 'aws' && !isEnvOnlyStorage) {
        try {
          try {
            toNonBlankString(req.body.s3Bucket);
          } catch (err) {
            throw new Error('S3 Bucket name is required');
          }
          try {
            toNonBlankString(req.body.s3Region);
          } catch (err) {
            throw new Error('S3 Region is required');
          }
          await configManager.updateConfigs(
            {
              'app:fileUploadType': fileUploadType,
              'aws:s3Region': toNonBlankString(req.body.s3Region),
              'aws:s3Bucket': toNonBlankString(req.body.s3Bucket),
            },
            { skipPubsub: true },
          );

          await updateOptionalSettings({
            'aws:s3CustomEndpoint': req.body.s3CustomEndpoint,
            'aws:s3AccessKeyId': req.body.s3AccessKeyId,
            'aws:s3SecretAccessKey': req.body.s3SecretAccessKey,
          });
        } catch (err) {
          const msg = `Error occurred in updating AWS S3 settings: ${err.message}`;
          logger.error('Error', err);
          return res.apiv3Err(new ErrorV3(msg, 'update-fileUploadType-failed'));
        }
      }

      if (fileUploadType === 'gcs' && !isEnvOnlyStorage) {
        try {
          await configManager.updateConfigs(
            {
              'app:fileUploadType': fileUploadType,
            },
            { skipPubsub: true },
          );

          await updateOptionalSettings({
            'gcs:bucket': req.body.gcsBucket,
            'gcs:uploadNamespace': req.body.gcsUploadNamespace,
            'gcs:apiKeyJsonPath': req.body.gcsApiKeyJsonPath,
          });
        } catch (err) {
          const msg = `Error occurred in updating GCS settings: ${err.message}`;
          logger.error('Error', err);
          return res.apiv3Err(new ErrorV3(msg, 'update-fileUploadType-failed'));
        }
      }

      if (fileUploadType === 'azure' && !isEnvOnlyStorage) {
        try {
          await configManager.updateConfigs(
            {
              'app:fileUploadType': fileUploadType,
            },
            { skipPubsub: true },
          );

          await updateOptionalSettings({
            'azure:tenantId': req.body.azureTenantId,
            'azure:clientId': req.body.azureClientId,
            'azure:clientSecret': req.body.azureClientSecret,
            'azure:storageAccountName': req.body.azureStorageAccountName,
            'azure:storageContainerName': req.body.azureStorageContainerName,
          });
        } catch (err) {
          const msg = `Error occurred in updating Azure settings: ${err.message}`;
          logger.error('Error', err);
          return res.apiv3Err(new ErrorV3(msg, 'update-fileUploadType-failed'));
        }
      }

      try {
        const relayModeField = RELAY_MODE_FIELDS.find(
          ({ storage }) => storage === fileUploadType,
        );

        if (relayModeField != null) {
          const relayMode = req.body[relayModeField.bodyKey];
          if (relayMode != null) {
            await configManager.updateConfig(
              relayModeField.configKey,
              relayMode,
              { skipPubsub: true },
            );
          }
        }
      } catch (err) {
        const msg = `Error occurred in updating ${fileUploadType} relay mode: ${err.message}`;
        logger.error('Error', err);
        return res.apiv3Err(new ErrorV3(msg, 'update-fileUploadType-failed'));
      }

      try {
        await crowi.setUpFileUpload(true);
        crowi.fileUploaderSwitchService.publishUpdatedMessage();

        const parameters = {
          action: SupportedAction.ACTION_ADMIN_FILE_UPLOAD_CONFIG_UPDATE,
        };
        activityEvent.emit('update', res.locals.activity._id, parameters);
        return res.apiv3({ responseParams: getFileUploadSettingParams() });
      } catch (err) {
        const msg = 'Error occurred in retrieving file upload configurations';
        logger.error('Error', err);
        return res.apiv3Err(new ErrorV3(msg, 'update-fileUploadType-failed'));
      }
    },
  );

  return router;
};
