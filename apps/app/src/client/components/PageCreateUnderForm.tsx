import type React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Origin } from '@growi/core';
import { pagePathUtils } from '@growi/core/dist/utils';
import { useTranslation } from 'next-i18next';
import { debounce } from 'throttle-debounce';

import { useCreatePage } from '~/client/services/create-page/use-create-page';
import { exist } from '~/client/services/page-operation';
import { useToastrOnError } from '~/client/services/use-toastr-on-error';

import PagePathAutoComplete from './PagePathAutoComplete';
import { resolvePageCreateTarget } from './resolve-page-create-target';

const { isUsersHomepage } = pagePathUtils;

type Props = {
  readonly initialPath: string;
  readonly isSearchServiceReachable: boolean;
  readonly onTerminated: () => void;
};

/**
 * The "Create under" form of PageCreateModal.
 * Mount it only while the modal is open so that the input starts from `initialPath` on every open.
 */
export const PageCreateUnderForm = ({
  initialPath,
  isSearchServiceReachable,
  onTerminated,
}: Props): React.JSX.Element => {
  const { t } = useTranslation();
  const { create } = useCreatePage();

  const [pageNameInput, setPageNameInput] = useState(initialPath);
  const [isMatchedWithUserHomepagePath, setIsMatchedWithUserHomepagePath] =
    useState(false);

  const checkIsUsersHomepageDebounce = useMemo(() => {
    return debounce(1000, (input: string) => {
      setIsMatchedWithUserHomepagePath(isUsersHomepage(input));
    });
  }, []);

  useEffect(() => {
    checkIsUsersHomepageDebounce(pageNameInput);
    // A bare cancel() disables the debounced function for good, which StrictMode's effect re-run would trigger
    return () => checkIsUsersHomepageDebounce.cancel({ upcomingOnly: true });
  }, [checkIsUsersHomepageDebounce, pageNameInput]);

  // A ref, not state, so that a second click in the same tick is also rejected
  const isSubmittingRef = useRef(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const createInputPage = useCallback(async () => {
    if (isSubmittingRef.current) return;
    isSubmittingRef.current = true;
    setIsSubmitting(true);

    try {
      const target = await resolvePageCreateTarget(
        pageNameInput,
        async (path) => (await exist(path)).isExist,
      );
      await create(
        { ...target, wip: true, origin: Origin.View },
        { onTerminated },
      );
    } finally {
      isSubmittingRef.current = false;
      setIsSubmitting(false);
    }
  }, [create, onTerminated, pageNameInput]);

  const createInputPageWithToastr = useToastrOnError(createInputPage);

  const submitHandler = useCallback(
    (e: React.FormEvent<HTMLFormElement>) => {
      // prevent page transition by submit
      e.preventDefault();
      createInputPageWithToastr();
    },
    [createInputPageWithToastr],
  );

  return (
    <div className="row" data-testid="row-create-page-under-below">
      <fieldset className="col-12 mb-4">
        <h3 className="pb-2">{t('Create under')}</h3>

        <div className="d-sm-flex align-items-center justify-items-between">
          <div className="flex-fill">
            {isSearchServiceReachable ? (
              <PagePathAutoComplete
                initializedPath={initialPath}
                addTrailingSlash
                onSubmit={createInputPageWithToastr}
                onInputChange={(value) => setPageNameInput(value)}
                autoFocus
              />
            ) : (
              <form onSubmit={submitHandler}>
                <input
                  type="text"
                  value={pageNameInput}
                  className="form-control flex-fill"
                  placeholder={t('Input page name')}
                  onChange={(e) => setPageNameInput(e.target.value)}
                  required
                />
              </form>
            )}
          </div>

          <div className="d-flex justify-content-end mt-1 mt-sm-0">
            <button
              type="button"
              data-testid="btn-create-page-under-below"
              className="grw-btn-create-page btn btn-outline-primary rounded-pill text-nowrap ms-3"
              onClick={createInputPageWithToastr}
              disabled={isMatchedWithUserHomepagePath || isSubmitting}
            >
              <span className="material-symbols-outlined">description</span>
              {t('Create')}
            </button>
          </div>
        </div>
        {isMatchedWithUserHomepagePath && (
          <p className="text-danger mt-2">
            Error: Cannot create page under /user page directory.
          </p>
        )}
      </fieldset>
    </div>
  );
};
