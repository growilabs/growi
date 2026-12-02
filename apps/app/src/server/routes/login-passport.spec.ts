import type { NextFunction, Request, Response } from 'express';
import passport from 'passport';
import { mock } from 'vitest-mock-extended';

import { ExternalAccountLoginError } from '~/models/vo/external-account-login-error';
import type Crowi from '~/server/crowi';
import type PassportService from '~/server/service/passport';

import { setup } from './login-passport';

describe('OIDC login routes', () => {
  let ensureOidcStrategySetup: ReturnType<typeof vi.fn<() => Promise<boolean>>>;
  let routes: ReturnType<typeof setup>;
  let authenticateSpy: ReturnType<typeof vi.spyOn>;
  let authenticateHandler: ReturnType<typeof vi.fn>;
  let next: ReturnType<typeof vi.fn<NextFunction>>;

  beforeEach(() => {
    ensureOidcStrategySetup = vi.fn<() => Promise<boolean>>();
    const crowi = mock<Crowi>({
      passportService: mock<PassportService>({ ensureOidcStrategySetup }),
      configManager: mock<Crowi['configManager']>(),
    });
    routes = setup(crowi, mock());

    authenticateHandler = vi.fn();
    authenticateSpy = vi
      .spyOn(passport, 'authenticate')
      .mockReturnValue(authenticateHandler);
    next = vi.fn<NextFunction>();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe.each`
    route
    ${'loginWithOidc'}
    ${'loginPassportOidcCallback'}
  `('$route', ({ route }) => {
    it('rejects with ExternalAccountLoginError without authenticating when OIDC cannot be set up', async () => {
      ensureOidcStrategySetup.mockResolvedValue(false);

      await routes[route](mock<Request>(), mock<Response>(), next);

      expect(next).toHaveBeenCalledWith(expect.any(ExternalAccountLoginError));
      expect(authenticateSpy).not.toHaveBeenCalled();
    });
  });

  it('loginWithOidc authenticates with the oidc strategy once OIDC is set up', async () => {
    ensureOidcStrategySetup.mockResolvedValue(true);

    await routes.loginWithOidc(mock<Request>(), mock<Response>(), next);

    expect(authenticateSpy).toHaveBeenCalledWith('oidc');
    expect(authenticateHandler).toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
  });
});
