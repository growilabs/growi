/**
 * The file delivery method in the whole form: which storage it belongs to, and
 * what is sent when the form is saved. Only the API client is replaced.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import FileUploadSetting from './FileUploadSetting';

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  put: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  growiCloudUri: undefined as string | undefined,
  growiAppIdForGrowiCloud: undefined as number | undefined,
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
  useGrowiCloudUri: () => mocks.growiCloudUri,
  useGrowiAppIdForGrowiCloud: () => mocks.growiAppIdForGrowiCloud,
}));
vi.mock('next-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const RELAY = 'admin:app_setting.file_delivery_method_relay';
const REDIRECT = 'admin:app_setting.file_delivery_method_redirect';

const storages = [
  {
    type: 'aws',
    relayField: 's3ReferenceFileWithRelayMode',
    bucket: 's3Bucket',
  },
  {
    type: 'gcs',
    relayField: 'gcsReferenceFileWithRelayMode',
    bucket: 'gcsBucket',
  },
  {
    type: 'azure',
    relayField: 'azureReferenceFileWithRelayMode',
    bucket: 'azureStorageContainerName',
  },
];

const setup = async (appSettingsParams: Record<string, unknown>) => {
  // Like the server, answer with the settings in effect after the save.
  const saved = { ...appSettingsParams };
  mocks.get.mockImplementation(async () => ({
    data: { appSettingsParams: { ...saved } },
  }));
  mocks.put.mockImplementation(async (_url, params) => {
    Object.assign(saved, params);
    return { data: { responseParams: { ...saved } } };
  });
  const { container } = render(<FileUploadSetting />);
  await screen.findByText('commons:Update');
  if (storages.some(({ type }) => type === appSettingsParams.fileUploadType)) {
    // The storage section appears one render after the form.
    await waitFor(() =>
      expect(container.querySelector('.dropdown-toggle')).not.toBeNull(),
    );
  }
  return {
    typeInto: (name: string, value: string) => {
      const input = container.querySelector(`input[name="${name}"]`);
      if (input == null) throw new Error(`no input ${name}`);
      fireEvent.change(input, { target: { value } });
    },
    toggle: () => container.querySelector('.dropdown-toggle'),
    choose: (label: string) =>
      fireEvent.click(screen.getByText(label, { selector: '.dropdown-item' })),
    save: async () => {
      mocks.put.mockClear();
      fireEvent.click(screen.getByText('commons:Update'));
      await waitFor(() => expect(mocks.put).toHaveBeenCalledTimes(1));
      await waitFor(() =>
        expect(
          mocks.toastSuccess.mock.calls.length +
            mocks.toastError.mock.calls.length,
        ).toBeGreaterThan(0),
      );
      return mocks.put.mock.calls[0][1];
    },
  };
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.growiCloudUri = undefined;
  mocks.growiAppIdForGrowiCloud = undefined;
});

describe.each(storages)('file delivery method of $type', ({
  type,
  relayField,
  bucket,
}) => {
  it('shows the method of the selected storage', async () => {
    const { toggle } = await setup({
      fileUploadType: type,
      [relayField]: true,
    });

    expect(toggle()).toHaveTextContent(RELAY);
  });

  it('is not sent unless the administrator changed it', async () => {
    const { typeInto, save } = await setup({
      fileUploadType: type,
      [relayField]: true,
    });
    typeInto(bucket, 'new-bucket');

    const sent = await save();

    expect(sent).toMatchObject({ [bucket]: 'new-bucket' });
    expect(sent).not.toHaveProperty(relayField);
  });

  it('is sent once when the administrator changes it, not again on the next save', async () => {
    const { choose, typeInto, save, toggle } = await setup({
      fileUploadType: type,
      [relayField]: false,
    });
    choose(RELAY);
    expect(await save()).toMatchObject({ [relayField]: true });
    expect(toggle()).toHaveTextContent(RELAY);

    typeInto(bucket, 'new-bucket');

    expect(await save()).not.toHaveProperty(relayField);
  });
});

it.each([
  'local',
  'mongodb',
])('shows no delivery method for %s', async (fileUploadType) => {
  const { toggle } = await setup({ fileUploadType });

  expect(toggle()).toBeNull();
});

it('reports a refused change instead of a success', async () => {
  const { choose, save } = await setup({
    fileUploadType: 'gcs',
    gcsReferenceFileWithRelayMode: false,
  });
  const error = new Error('fixed by an environment variable');
  mocks.put.mockRejectedValue(error);
  choose(RELAY);

  await save();

  expect(mocks.toastError).toHaveBeenCalledWith(error);
  expect(mocks.toastSuccess).not.toHaveBeenCalled();
});

it('locks the delivery method while the connection settings stay editable', async () => {
  const { toggle, typeInto, save } = await setup({
    fileUploadType: 'gcs',
    gcsReferenceFileWithRelayMode: false,
    useOnlyEnvVarsForRelayMode: true,
  });
  expect(toggle()).toBeDisabled();
  expect(toggle()).toHaveTextContent(REDIRECT);
  typeInto('gcsBucket', 'new-bucket');

  expect(await save()).toMatchObject({ gcsBucket: 'new-bucket' });
});

it('points to the GROWI.cloud admin panel while locked on GROWI.cloud', async () => {
  mocks.growiCloudUri = 'https://growi.cloud';
  mocks.growiAppIdForGrowiCloud = 1;

  await setup({ fileUploadType: 'gcs', useOnlyEnvVarsForRelayMode: true });

  expect(
    screen.getByText(
      'admin:app_setting.file_delivery_method_note_for_the_only_env_option_cloud',
    ),
  ).toBeInTheDocument();
});
