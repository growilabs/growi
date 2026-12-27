import type { NextFunction, Request, Response } from 'express';
import passport from 'passport';
import type { Mock, MockInstance } from 'vitest';
import { mock } from 'vitest-mock-extended';

import { ExternalAccountLoginError } from '~/models/vo/external-account-login-error';
import type Crowi from '~/server/crowi';
import type PassportService from '~/server/service/passport';

import { setup } from './login-passport';

describe('OIDC login routes', () => {
  let passportService: ReturnType<typeof mock<PassportService>>;
  let routes: ReturnType<typeof setup>;
  let authenticateSpy: MockInstance<typeof passport.authenticate>;
  let authenticateHandler: Mock;
  let next: Mock<NextFunction>;

  beforeEach(() => {
    passportService = mock<PassportService>();
    routes = setup(mock<Crowi>({ passportService }), mock());

    authenticateHandler = vi.fn();
    authenticateSpy = vi
      .spyOn(passport, 'authenticate')
      .mockReturnValue(authenticateHandler);
    next = vi.fn<NextFunction>();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    'loginWithOidc',
    'loginPassportOidcCallback',
  ] as const)('%s rejects with ExternalAccountLoginError without authenticating when OIDC cannot be set up', async (route) => {
    passportService.ensureOidcStrategySetup.mockResolvedValue(false);

    await routes[route](mock<Request>(), mock<Response>(), next);

    expect(next).toHaveBeenCalledWith(expect.any(ExternalAccountLoginError));
    expect(authenticateSpy).not.toHaveBeenCalled();
  });

  it('loginWithOidc authenticates with the oidc strategy once OIDC is set up', async () => {
    passportService.ensureOidcStrategySetup.mockResolvedValue(true);

    await routes.loginWithOidc(mock<Request>(), mock<Response>(), next);

    expect(authenticateSpy).toHaveBeenCalledWith('oidc');
    expect(authenticateHandler).toHaveBeenCalled();
    expect(next).not.toHaveBeenCalled();
  });
});
