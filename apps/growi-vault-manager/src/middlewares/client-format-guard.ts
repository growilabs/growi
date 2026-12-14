import {
  VAULT_CLIENT_FORMAT_HEADER,
  VAULT_PLACEMENT_FORMAT_VERSION,
} from '@growi/core/dist/interfaces/vault';
import { Middleware, Next, Req, Res } from '@tsed/common';
import type { NextFunction, Request, Response } from 'express';

import { CLIENT_PAIRING_EXPLANATION } from '../services/client-pairing-message.js';

/**
 * Refuses an internal request whose sender does not state the placement format
 * version vault-manager works with. Apply it after SharedSecretAuth, on the
 * endpoints apps/app calls (not on the operator-facing maintenance routes).
 *
 * A missing header means a GROWI older than the one that sends it (v8.0 or
 * earlier), so the 409 body explains the version pairing.
 */
@Middleware()
export class ClientFormatGuard {
  use(
    @Req() req: Pick<Request, 'headers'>,
    @Res() res: Response,
    @Next() next: NextFunction,
  ): void {
    const header = req.headers[VAULT_CLIENT_FORMAT_HEADER];

    if (header == null) {
      res.status(409).json({
        name: 'CONFLICT',
        status: 409,
        message: `missing ${VAULT_CLIENT_FORMAT_HEADER} header: ${CLIENT_PAIRING_EXPLANATION}`,
      });
      return;
    }

    if (header !== String(VAULT_PLACEMENT_FORMAT_VERSION)) {
      res.status(409).json({
        name: 'CONFLICT',
        status: 409,
        message: `format version mismatch: vault-manager is at ${VAULT_PLACEMENT_FORMAT_VERSION}, request expects ${String(header)}`,
      });
      return;
    }

    next();
  }
}
