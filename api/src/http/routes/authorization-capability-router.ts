import { Router } from 'express';
import {
  AuthenticationError,
  ForbiddenAppError,
  MANATOS_COMPANY,
  effectiveEntityKeys,
  resolvePlatform,
} from '@manatos/shared/modern';

import { apiContextRuntime } from '../../context/api-context-runtime.js';
import type { AuthorizationService } from '../../auth/authorization-service.js';
import { sendQuery } from '../response.js';

/**
 * Safe request-wide collection capability projection for shell/navigation use.
 *
 * Consumers receive resolved capability facts only. Role matrices, organization
 * traversal and entity-specific authorization policy remain inside
 * AuthorizationService. Record-sensitive capabilities still use each entity's
 * normal /:id/$capabilities route.
 */
export function createAuthorizationCapabilityRouter(authorization: AuthorizationService): Router {
  const router = Router();

  router.get('/entities/$capabilities', async (req, res) => {
    if (!req.auth) throw new AuthenticationError();

    const assertCurrent = req.assertCommittedRead ?? authorization.beginCommittedRead();
    const requestedPlatformId =
      typeof req.query.platformId === 'string' ? req.query.platformId.trim() : '';
    const selected = apiContextRuntime.currentPlatformId();
    const platform =
      requestedPlatformId || selected !== null
        ? resolvePlatform(MANATOS_COMPANY, requestedPlatformId || selected)
        : null;
    if (requestedPlatformId && platform?.id !== requestedPlatformId) {
      res.status(404).json({ success: false, error: { message: 'Unknown platform.' } });
      return;
    }
    // Capability projection must use the requested platform, not the header's
    // default selector. Cross-platform selection requires the authoritative entitlement.
    if (platform && platform.id !== selected) {
      if (!(await authorization.platformCapabilities(req.auth, platform.id)).platformAccess)
        throw new ForbiddenAppError('Platform access denied.');
      apiContextRuntime.setPlatform(platform.id);
    }
    const entityKeys = [...effectiveEntityKeys(MANATOS_COMPANY, platform)].sort();
    const entities = await authorization.entityCollectionCapabilities(req.auth, entityKeys);

    assertCurrent();
    sendQuery(res, { platformId: platform?.id ?? null, entities });
  });

  /**
   * One authoritative projection for UI page-context hydration. Keeping platform
   * and entity capabilities in one API operation prevents every rendered UI
   * request from repeating two independent authorization round trips while the
   * API remains the sole owner of authorization policy.
   */
  router.get('/context/:platformId/$capabilities', async (req, res) => {
    if (!req.auth) throw new AuthenticationError();

    const assertCurrent = req.assertCommittedRead ?? authorization.beginCommittedRead();
    const platformId = String(req.params.platformId ?? '').trim();
    const platform = resolvePlatform(MANATOS_COMPANY, platformId);
    if (platformId !== platform.id) {
      res.status(404).json({ success: false, error: { message: 'Unknown platform.' } });
      return;
    }

    // Capability projection must use the requested platform, not the header's
    // default selector. Cross-platform selection requires the authoritative entitlement.
    if (platform.id !== apiContextRuntime.currentPlatformId()) {
      if (!(await authorization.platformCapabilities(req.auth, platform.id)).platformAccess)
        throw new ForbiddenAppError('Platform access denied.');
      apiContextRuntime.setPlatform(platform.id);
    }
    const entityKeys = [...effectiveEntityKeys(MANATOS_COMPANY, platform)].sort();
    const [platformCapabilities, entities] = await Promise.all([
      authorization.platformCapabilities(req.auth, platformId),
      authorization.entityCollectionCapabilities(req.auth, entityKeys),
    ]);

    assertCurrent();
    sendQuery(res, {
      platformId,
      user: {
        id: req.auth.userId,
        name: req.auth.userName,
        role: req.auth.role,
      },
      platformCapabilities,
      entities,
    });
  });

  return router;
}
