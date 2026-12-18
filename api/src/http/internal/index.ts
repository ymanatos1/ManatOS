import { Router } from 'express';

import type { IEmailService } from '../../email/email-service.js';
import type { ExternalIdentityService } from '../../services/index.js';
import type { SysBOExtAuthProviderService } from '../../services/sysbo/external-auth-provider-service.js';
import type { SysBOUserService } from '../../services/sysbo/user-service.js';
import { createInternalAuthRouter } from './auth-router.js';
import type { PasswordRecoveryService } from '../../auth/password-recovery.js';
import { createInternalPasswordRecoveryRouter } from './password-recovery-router.js';
import { createInternalEmailRouter } from './email-router.js';
import { createInternalExternalAuthProviderRouter } from './external-auth-provider-router.js';
import { createInternalExternalIdentityRouter } from './external-identity-router.js';
import { createInternalUserAccountRouter } from './user-account-router.js';

export interface InternalRouterServices {
  users: SysBOUserService;
  externalIdentities: ExternalIdentityService;
  email: IEmailService;
  extAuthProviders: SysBOExtAuthProviderService;
  passwordRecovery: PasswordRecoveryService;
}

/**
 * Composes trusted UI -> API routes behind one /api/v1/internal security boundary.
 *
 * requireInternalApiKey is intentionally applied by app.ts before this router;
 * subrouters add user/Admin Bearer checks only where credential material needs
 * the additional authenticated administrator boundary.
 */
export function createInternalRouter(services: InternalRouterServices) {
  const router = Router();

  router.use('/email', createInternalEmailRouter(services.users, services.email));
  router.use('/auth', createInternalAuthRouter(services.users));
  router.use(
    '/auth/password-recovery',
    createInternalPasswordRecoveryRouter(services.passwordRecovery),
  );
  router.use(createInternalExternalIdentityRouter(services.externalIdentities));
  router.use(createInternalUserAccountRouter(services.users));
  router.use(
    '/external-auth-providers',
    createInternalExternalAuthProviderRouter(services.extAuthProviders),
  );

  return router;
}
