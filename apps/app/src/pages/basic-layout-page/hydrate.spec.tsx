import type { ReactNode } from 'react';
import { renderHook } from '@testing-library/react';
import { createStore, Provider } from 'jotai';

import { isAttachmentFullTextSearchEnabledAtom } from '~/states/server-configurations';

import { useHydrateBasicLayoutConfigurationAtoms } from './hydrate';
import type { SearchConfigurationProps } from './types';

const hydrate = (
  searchConfig: SearchConfigurationProps['searchConfig'] | undefined,
) => {
  const store = createStore();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <Provider store={store}>{children}</Provider>
  );
  renderHook(
    () =>
      useHydrateBasicLayoutConfigurationAtoms(
        searchConfig,
        undefined,
        undefined,
      ),
    { wrapper },
  );
  return store.get(isAttachmentFullTextSearchEnabledAtom);
};

const baseSearchConfig = {
  isSearchServiceConfigured: true,
  isSearchServiceReachable: true,
  isSearchScopeChildrenAsDefault: false,
};

describe('useHydrateBasicLayoutConfigurationAtoms: isAttachmentFullTextSearchEnabledAtom', () => {
  it('is enabled when the SSR prop is true', () => {
    expect(
      hydrate({ ...baseSearchConfig, isAttachmentFullTextSearchEnabled: true }),
    ).toBe(true);
  });

  it('stays disabled when the SSR prop is false', () => {
    expect(
      hydrate({
        ...baseSearchConfig,
        isAttachmentFullTextSearchEnabled: false,
      }),
    ).toBe(false);
  });

  it('stays disabled when the SSR prop is absent', () => {
    expect(hydrate(baseSearchConfig)).toBe(false);
  });

  it('stays disabled when there is no searchConfig', () => {
    expect(hydrate(undefined)).toBe(false);
  });
});
