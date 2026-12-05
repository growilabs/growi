import { StrictMode } from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createStore, Provider } from 'jotai';

import { usePageCreateModalActions } from '~/states/ui/modal/page-create';

const mockCreate = vi.hoisted(() => vi.fn());
const mockExist = vi.hoisted(() => vi.fn());

vi.mock('next-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => key,
    i18n: { language: 'en_US' },
  }),
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('~/client/services/create-page/use-create-page', () => ({
  useCreatePage: () => ({ isCreating: false, create: mockCreate }),
}));
vi.mock('~/client/services/page-operation', () => ({
  exist: mockExist,
}));
vi.mock('~/client/services/create-page', () => ({
  useCreateTemplatePage: () => ({ createTemplate: vi.fn() }),
}));
vi.mock('~/states/global', () => ({
  useCurrentUser: () => ({ username: 'alice' }),
}));
vi.mock('~/states/context', () => ({
  useGrowiDocumentationUrl: () => 'https://docs.growi.org',
}));

const { default: PageCreateModal } = await import('./PageCreateModal');

const ModalOpener = (): React.JSX.Element => {
  const { open, close } = usePageCreateModalActions();
  return (
    <>
      <button type="button" onClick={() => open('/Sandbox')}>
        open-on-sandbox
      </button>
      <button type="button" onClick={() => close()}>
        close-modal
      </button>
    </>
  );
};

// The modal stays mounted in the layout while closed, so it must be rendered before it is opened.
// StrictMode matches the app's `reactStrictMode`, which re-runs effects on mount.
const renderClosedModal = () => {
  render(
    <StrictMode>
      <Provider store={createStore()}>
        <ModalOpener />
        <PageCreateModal />
      </Provider>
    </StrictMode>,
  );
};

const getCreateUnderInput = () =>
  screen.getByPlaceholderText('Input page name');
const clickCreateUnder = () =>
  userEvent.click(screen.getByTestId('btn-create-page-under-below'));

beforeEach(() => {
  mockCreate.mockResolvedValue(undefined);
  mockExist.mockImplementation(async (path: string) => ({
    isExist: path === '/Sandbox',
  }));
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('PageCreateModal "Create under" form', () => {
  it('creates an untitled page under the path the modal was opened on when the initial input is kept', async () => {
    renderClosedModal();

    await userEvent.click(screen.getByText('open-on-sandbox'));
    expect(getCreateUnderInput()).toHaveValue('/Sandbox/');

    await clickCreateUnder();

    expect(mockCreate).toHaveBeenCalledOnce();
    const [params] = mockCreate.mock.calls[0];
    expect(params).toMatchObject({ parentPath: '/Sandbox' });
    expect(params).not.toHaveProperty('path');
  });

  it('starts from the opened path again after reopening, discarding the previous input', async () => {
    renderClosedModal();

    await userEvent.click(screen.getByText('open-on-sandbox'));
    await userEvent.clear(getCreateUnderInput());
    await userEvent.type(getCreateUnderInput(), '/Other/page');
    await userEvent.click(screen.getByText('close-modal'));
    await userEvent.click(screen.getByText('open-on-sandbox'));

    expect(getCreateUnderInput()).toHaveValue('/Sandbox/');

    await clickCreateUnder();

    const [params] = mockCreate.mock.calls[0];
    expect(params).toMatchObject({ parentPath: '/Sandbox' });
    expect(params).not.toHaveProperty('path');
  });

  it('creates the page at the typed path when the input does not end with "/"', async () => {
    renderClosedModal();

    await userEvent.click(screen.getByText('open-on-sandbox'));
    await userEvent.type(getCreateUnderInput(), 'child');
    await clickCreateUnder();

    expect(mockCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        path: '/Sandbox/child',
        parentPath: '/Sandbox',
      }),
      expect.anything(),
    );
  });

  it('creates the typed page when the input ends with "/" but the page does not exist yet', async () => {
    renderClosedModal();

    await userEvent.click(screen.getByText('open-on-sandbox'));
    await userEvent.type(getCreateUnderInput(), 'new-child/');
    await clickCreateUnder();

    expect(mockCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        path: '/Sandbox/new-child',
        parentPath: '/Sandbox',
      }),
      expect.anything(),
    );
  });

  it('sends only one create request while the previous one is still in progress', async () => {
    mockCreate.mockReturnValue(new Promise(() => {}));
    renderClosedModal();

    await userEvent.click(screen.getByText('open-on-sandbox'));
    await clickCreateUnder();
    await clickCreateUnder();

    expect(mockCreate).toHaveBeenCalledOnce();
  });

  it('disables Create and shows an error once the input settles on a user homepage path', async () => {
    renderClosedModal();

    await userEvent.click(screen.getByText('open-on-sandbox'));
    await userEvent.clear(getCreateUnderInput());
    await userEvent.type(getCreateUnderInput(), '/user/bob');

    expect(
      await screen.findByText(
        'Error: Cannot create page under /user page directory.',
        {},
        { timeout: 2000 },
      ),
    ).toBeInTheDocument();
    expect(screen.getByTestId('btn-create-page-under-below')).toBeDisabled();
  });
});
