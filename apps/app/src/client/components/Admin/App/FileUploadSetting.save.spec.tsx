/**
 * What the form shows and sends after a save. Only the API client is replaced,
 * by a store that behaves like the server: a blank value removes the setting,
 * and an environment variable is the fallback, which the Azure settings show
 * separately from the database value.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import FileUploadSetting from './FileUploadSetting';

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  put: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
}));
vi.mock('~/client/util/apiv3-client', () => ({
  apiv3Get: mocks.get,
  apiv3Put: mocks.put,
}));
vi.mock('~/client/util/toastr', () => ({
  toastSuccess: mocks.toastSuccess,
  toastError: mocks.toastError,
}));
vi.mock('~/states/global', () => ({
  useGrowiCloudUri: () => undefined,
  useGrowiAppIdForGrowiCloud: () => undefined,
}));
vi.mock('next-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

type Settings = Record<string, string | boolean>;

const setup = async (saved: Settings, env: Settings = {}) => {
  const db: Settings = { ...saved };
  const inEffect = () => ({ ...env, ...db });
  mocks.get.mockImplementation(async () => ({
    data: {
      appSettingsParams:
        saved.fileUploadType === 'azure' ? { ...db } : inEffect(),
    },
  }));
  mocks.put.mockImplementation(async (_url: string, params: Settings) => {
    for (const [field, value] of Object.entries(params)) {
      if (value === '') delete db[field];
      else db[field] = value;
    }
    return { data: { responseParams: inEffect() } };
  });

  const { container } = render(<FileUploadSetting />);
  await screen.findByText('commons:Update');
  const input = (name: string) => {
    const element = container.querySelector<HTMLInputElement>(
      `input[name="${name}"]`,
    );
    if (element == null) throw new Error(`no input ${name}`);
    return element;
  };
  return {
    db,
    input,
    type: (name: string, value: string) =>
      fireEvent.change(input(name), { target: { value } }),
    save: async () => {
      mocks.toastSuccess.mockClear();
      fireEvent.click(screen.getByText('commons:Update'));
      await waitFor(() => expect(mocks.toastSuccess).toHaveBeenCalled());
    },
  };
};

describe.each([
  {
    type: 'aws',
    cleared: 's3CustomEndpoint',
    other: 's3Bucket',
    envShown: 'from-env',
  },
  {
    type: 'gcs',
    cleared: 'gcsUploadNamespace',
    other: 'gcsBucket',
    envShown: 'from-env',
  },
  {
    type: 'azure',
    cleared: 'azureTenantId',
    other: 'azureStorageContainerName',
    envShown: '',
  },
])('saving the $type settings', ({
  type: fileUploadType,
  cleared,
  other,
  envShown,
}) => {
  it('keeps a cleared setting cleared, on screen and on the next save', async () => {
    const { db, input, type, save } = await setup({
      fileUploadType,
      [cleared]: 'old',
      [other]: 'first',
    });
    type(cleared, '');
    type(other, 'second');
    await save();

    await waitFor(() => expect(input(cleared)).toHaveValue(''));
    type(other, 'third');
    await save();

    expect(input(cleared)).toHaveValue('');
    expect(db).not.toHaveProperty(cleared);
    expect(db).toMatchObject({ [other]: 'third' });
  });

  it('shows a cleared setting as after a reload when an environment variable takes over', async () => {
    const { input, type, save } = await setup(
      { fileUploadType, [cleared]: 'from-db' },
      { [cleared]: 'from-env' },
    );
    type(cleared, '');
    await save();

    await waitFor(() => expect(input(cleared)).toHaveValue(envShown));
  });

  it('shows the same as after a reload when clearing changes nothing', async () => {
    const { input, type, save } = await setup(
      { fileUploadType },
      { [cleared]: 'from-env' },
    );
    type(cleared, '');
    await save();

    await waitFor(() => expect(input(cleared)).toHaveValue(envShown));
  });
});

describe.each([
  {
    type: 'aws',
    fields: ['s3CustomEndpoint', 's3AccessKeyId', 's3SecretAccessKey'],
    other: 's3Bucket',
  },
  {
    type: 'gcs',
    fields: ['gcsApiKeyJsonPath', 'gcsUploadNamespace'],
    other: 'gcsBucket',
  },
  {
    type: 'azure',
    fields: [
      'azureTenantId',
      'azureClientId',
      'azureClientSecret',
      'azureStorageAccountName',
    ],
    other: 'azureStorageContainerName',
  },
])('untouched $type settings', ({ type: fileUploadType, fields, other }) => {
  const env = Object.fromEntries(fields.map((name) => [name, `env-${name}`]));

  it('are not sent, so the values of environment variables are not stored', async () => {
    const { db, type, save } = await setup({ fileUploadType }, env);
    type(other, 'changed');
    await save();

    const sent = mocks.put.mock.lastCall?.[1];
    expect(sent).toMatchObject({ [other]: 'changed' });
    for (const field of fields) {
      expect(sent).not.toHaveProperty(field);
      expect(db).not.toHaveProperty(field);
    }
  });

  it('are not stored either after one of them was cleared without effect', async () => {
    const { db, type, save } = await setup({ fileUploadType }, env);
    type(fields[0], '');
    await save();
    type(other, 'changed');
    await save();

    expect(db).not.toHaveProperty(fields[0]);
  });

  it('are sent once they are changed', async () => {
    const { db, type, save } = await setup({ fileUploadType }, env);
    for (const field of fields) type(field, `new-${field}`);
    await save();

    expect(db).toMatchObject(
      Object.fromEntries(fields.map((field) => [field, `new-${field}`])),
    );
  });
});

it('keeps an unchanged setting when another one is saved', async () => {
  const { db, input, type, save } = await setup({
    fileUploadType: 'azure',
    azureTenantId: 'tenant',
    azureStorageContainerName: 'first',
  });
  type('azureStorageContainerName', 'second');
  await save();

  expect(input('azureTenantId')).toHaveValue('tenant');
  expect(db).toMatchObject({ azureTenantId: 'tenant' });
});

it('does not store the value of an environment variable for a blank Azure setting', async () => {
  const { db, input, type, save } = await setup(
    { fileUploadType: 'azure', azureStorageContainerName: 'first' },
    { azureStorageAccountName: 'from-env' },
  );
  type('azureStorageContainerName', 'second');
  await save();
  type('azureStorageContainerName', 'third');
  await save();

  expect(input('azureStorageAccountName')).toHaveValue('');
  expect(db).toMatchObject({ azureStorageContainerName: 'third' });
  expect(db).not.toHaveProperty('azureStorageAccountName');
});

it('keeps the form on screen while the settings are read again', async () => {
  const { input, type, save } = await setup({ fileUploadType: 'gcs' });
  const bucket = input('gcsBucket');
  type('gcsBucket', 'new');
  await save();

  expect(bucket).toBeInTheDocument();
});

it('reports the save as done, and shows no outdated settings, when they cannot be read again', async () => {
  const { type, save } = await setup({
    fileUploadType: 'gcs',
    gcsBucket: 'old',
  });
  mocks.get.mockRejectedValue(new Error('network'));
  type('gcsBucket', 'new');
  await save();

  expect(mocks.toastError).not.toHaveBeenCalled();
  expect(await screen.findByText('Error loading settings')).toBeInTheDocument();
});
