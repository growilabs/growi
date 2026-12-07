import type React from 'react';
import { act, renderHook } from '@testing-library/react';
import { createStore, Provider } from 'jotai';

import { useGrantedGroupsInheritanceSelectModalStatus } from '~/states/ui/modal/granted-groups-inheritance-select';

import { useCreatePage } from './use-create-page';

const mocks = vi.hoisted(() => ({
  getIsNonUserRelatedGroupsGranted: vi.fn(),
  createPage: vi.fn(),
}));

vi.mock('next/router', () => ({
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('~/client/services/page-operation', () => ({
  getIsNonUserRelatedGroupsGranted: mocks.getIsNonUserRelatedGroupsGranted,
}));
vi.mock('./create-page', () => ({
  createPage: mocks.createPage,
}));

const renderUseCreatePage = () => {
  const store = createStore();
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <Provider store={store}>{children}</Provider>
  );
  return renderHook(
    () => ({
      createPage: useCreatePage(),
      inheritanceModal: useGrantedGroupsInheritanceSelectModalStatus(),
    }),
    { wrapper },
  );
};

beforeEach(() => {
  mocks.getIsNonUserRelatedGroupsGranted.mockResolvedValue({
    isNonUserRelatedGroupsGranted: true,
  });
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('useCreatePage', () => {
  describe('when the parent is granted to groups the user does not belong to', () => {
    it('terminates the caller before handing an untitled page over to the inheritance modal', async () => {
      const onTerminated = vi.fn();
      const { result } = renderUseCreatePage();

      await act(() =>
        result.current.createPage.create(
          { parentPath: '/Sandbox' },
          { onTerminated },
        ),
      );

      expect(result.current.inheritanceModal.isOpened).toBe(true);
      expect(onTerminated).toHaveBeenCalled();
      expect(mocks.createPage).not.toHaveBeenCalled();
    });
  });
});
