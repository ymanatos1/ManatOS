import { Router, type Request, type Response } from 'express';
import {
  AUTH_RATE_LIMITS,
  EXTERNAL_PROVIDER_KEYS,
  InMemoryRateLimiter,
  type ExternalProviderKey,
} from '@manatos/shared/modern';
import {
  AuthWorkflows,
  OAuthStateStore,
  type ProviderCredentialTests,
} from '@manatos/shared-ui/node';

import type { Ng1HostConfig } from './config.js';
import type { Ng1AuthApi } from './auth-api.js';
import {
  authorizationUrl,
  exchangeCode,
  resolveProviderIdentity,
  type RuntimeOAuthProvider,
} from '@manatos/shared-ui/node';

const COOKIE = 'manatos_ng1_auth';
// The OAuth callback is outside the internal Auth resource prefix.
// One browser session cookie must reach both paths.
const COOKIE_PATH = '/';
const CALLBACK_PREFIX = '/auth/oauth';
const LIMITS = AUTH_RATE_LIMITS.loginByIp;

function existingCookie(req: Request): string | null {
  const value = req
    .get('cookie')
    ?.split(';')
    .map((item) => item.trim())
    .find((item) => item.startsWith(`${COOKIE}=`));
  return value ? value.slice(COOKIE.length + 1) : null;
}

function providerKey(raw: unknown): ExternalProviderKey | null {
  const key = typeof raw === 'string' ? raw.toLowerCase() : '';
  return EXTERNAL_PROVIDER_KEYS.find((item) => item === key) ?? null;
}

function popupAttempt(value: unknown): string | null {
  return typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)
    ? value
    : null;
}

function report(res: Response, result: string, attemptId?: string | null): void {
  // The OAuth provider uses a separate browser window; the ManatOS tab stays alive.
  // A callback signal is NEVER proof of authentication: the opener checks its host session.
  if (attemptId) {
    const message = JSON.stringify({ type: 'manatos:oauth-completed', attemptId, result });
    res
      .type('html')
      .send(
        '<!doctype html><meta charset="utf-8"><title>Authentication completed</title>' +
          '<p>Return to ManatOS to continue.</p><script>' +
          'try{const channel=new BroadcastChannel("manatos:oauth");channel.postMessage(' +
          message +
          ');channel.close()}catch{};' +
          'try{window.opener?.postMessage(' +
          message +
          ',location.origin)}catch{};' +
          'window.close()</script>',
      );
    return;
  }
  // Preserve the legacy direct-navigation callback contract when no popup was requested.
  res.redirect(303, `/?externalAuth=${encodeURIComponent(result)}`);
}

/**
 * EJS0-equivalent external Sign In boundary for NG1.
 *
 * - Only an anonymous, HttpOnly-cookie session can start this flow.
 * - OAuth state is single-use and bound to that exact session and provider.
 * - Provider tokens remain server-side and are discarded after profile lookup.
 * - A provider identity must ALREADY be linked to a SysBOUser in the API.
 * - API Bearer tokens remain server-side in the existing BrowserAuthSessions.
 *
 * New-account registration and account linking are separate, explicit flows;
 * an unlinked provider email can never silently authenticate another account.
 */
export function createNg1OAuthRouter(
  config: Ng1HostConfig,
  api: Ng1AuthApi,
  workflows: AuthWorkflows,
  credentialTests: ProviderCredentialTests,
): Router {
  const router = Router();
  router.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    res.set('Referrer-Policy', 'no-referrer');
    next();
  });
  const challenges = new OAuthStateStore();
  const attempts = new InMemoryRateLimiter();

  const publicOrigin = config.publicBaseUrl ?? null;

  const options = {
    httpOnly: true,
    secure: config.nodeEnv === 'production',
    sameSite: 'lax' as const,
    path: COOKIE_PATH,
  };

  async function configured(provider: ExternalProviderKey): Promise<RuntimeOAuthProvider | null> {
    if (
      !config.internalApiKey ||
      !publicOrigin ||
      (config.nodeEnv === 'production' && !publicOrigin.startsWith('https://'))
    ) {
      return null;
    }
    const providers = await api.runtimeProviders();
    return (
      providers.find(
        (item) => item.provider === provider && Boolean(item.clientId && item.clientSecret),
      ) ?? null
    );
  }

  function callbackUri(provider: ExternalProviderKey): string {
    return `${publicOrigin}${CALLBACK_PREFIX}/${provider}/callback`;
  }

  router.get('/availability', (_req, res) => {
    res.json({
      success: true,
      data: {
        enabled: Boolean(
          config.internalApiKey &&
          publicOrigin &&
          (config.nodeEnv !== 'production' || publicOrigin.startsWith('https://')),
        ),
      },
    });
  });

  /** An Admin tests one pending pair without changing sign-in or saved configuration. */
  router.get('/:provider/credential-test', async (req, res) => {
    const provider = providerKey(req.params.provider);
    const testId = typeof req.query.testId === 'string' ? req.query.testId : '';
    if (!provider || !/^[0-9a-f-]{36}$/i.test(testId)) return report(res, 'expired');
    try {
      const cookie = existingCookie(req);
      const restored = await workflows.restore(cookie, true);
      const session = cookie ? workflows.sessions.read(cookie) : null;
      if (restored.status !== 'authenticated' || restored.user.role !== 'Admin' || !session)
        return report(res, 'expired');
      const test = credentialTests.get(session.id, testId);
      if (!test || test.provider !== provider || test.status !== 'pending' || !test.clientSecret)
        return report(res, 'expired');
      if (!publicOrigin || !config.internalApiKey) return report(res, 'unavailable');
      const challenge = challenges.start(session.id, provider, 'credential-test', testId);
      res.redirect(
        302,
        authorizationUrl(
          {
            provider,
            clientId: test.clientId,
            clientSecret: test.clientSecret,
            scope: [...test.scope],
            callbackPath: CALLBACK_PREFIX + '/' + provider + '/callback',
            ...(test.tenant ? { tenant: test.tenant } : {}),
            label: provider,
            icon: '',
          },
          callbackUri(provider),
          challenge.state,
          challenge.codeChallenge,
          challenge.nonce,
        ),
      );
    } catch {
      report(res, 'unavailable');
    }
  });

  router.get('/:provider/start', async (req, res) => {
    const attemptId = popupAttempt(req.query.attempt);
    const provider = providerKey(req.params.provider);
    if (!provider) return report(res, 'unsupported', attemptId);

    const decision = attempts.record(
      `oauth:${req.ip ?? req.socket.remoteAddress ?? 'unknown'}`,
      LIMITS,
    );
    if (!decision.allowed) {
      res.set('Retry-After', String(decision.retryAfterSeconds));
      return report(res, 'limited', attemptId);
    }

    try {
      const selected = await configured(provider);
      if (!selected) return report(res, 'not-configured', attemptId);

      const cookie = existingCookie(req);
      let session = cookie ? workflows.sessions.read(cookie) : null;
      if (session?.apiAccessToken) {
        // A stale API token may outlive its validity in the browser session.
        const restored = await workflows.restore(cookie, true);
        if (restored.status === 'authenticated') return report(res, 'already-signed-in', attemptId);
        session = cookie ? workflows.sessions.read(cookie) : null;
      }

      if (!session) {
        const issued = workflows.sessions.createAnonymous();
        session = workflows.sessions.read(issued.cookieValue);
        res.cookie(COOKIE, issued.cookieValue, {
          ...options,
          maxAge: Math.max(1, issued.expiresAt - Date.now()),
        });
      }
      if (!session) throw new Error('Anonymous browser session could not be created.');

      const challenge = challenges.start(
        session.id,
        provider,
        'signin',
        undefined,
        attemptId ?? undefined,
      );
      res.set('Referrer-Policy', 'no-referrer');
      res.redirect(
        302,
        authorizationUrl(
          selected,
          callbackUri(provider),
          challenge.state,
          challenge.codeChallenge,
          challenge.nonce,
        ),
      );
    } catch {
      report(res, 'unavailable', attemptId);
    }
  });

  /** Cancel only the caller's pending OAuth state; no session or CTX mutations. */
  router.post('/:provider/cancel', (req, res) => {
    const provider = providerKey(req.params.provider);
    const attemptId = popupAttempt(req.query.attempt);
    const cookie = existingCookie(req);
    const session = cookie ? workflows.sessions.read(cookie) : null;
    if (!session || req.get('x-manatos-csrf') !== session.csrfToken)
      return res.status(403).json({ success: false, error: { code: 'CSRF_INVALID' } });
    const cancelled =
      provider && attemptId ? challenges.cancelAttempt(session.id, provider, attemptId) : false;
    return res.json({ success: true, data: { cancelled } });
  });

  router.get('/:provider/callback', async (req, res) => {
    const provider = providerKey(req.params.provider);
    if (!provider) return report(res, 'unsupported');

    const cookie = existingCookie(req);
    const session = cookie ? workflows.sessions.read(cookie) : null;
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    const challenge =
      session && state.length <= 512 ? challenges.consume(session.id, provider, state) : null;
    if (!challenge || !session || !cookie) return report(res, 'expired');

    // Credential testing never signs a user in or saves provider configuration.
    if (challenge.intent === 'credential-test') {
      const testId = challenge.testId ?? '';
      const test = credentialTests.get(session.id, testId);
      if (test && test.provider === provider && test.status === 'pending') {
        const code = typeof req.query.code === 'string' ? req.query.code : '';
        let verified = false;
        if (!req.query.error && code && code.length <= 4096 && test.clientSecret) {
          try {
            const material: RuntimeOAuthProvider = {
              provider,
              label: provider,
              icon: '',
              clientId: test.clientId,
              clientSecret: test.clientSecret,
              scope: [...test.scope],
              callbackPath: CALLBACK_PREFIX + '/' + provider + '/callback',
              ...(test.tenant ? { tenant: test.tenant } : {}),
            };
            const token = await exchangeCode(
              material,
              callbackUri(provider),
              code,
              challenge.codeVerifier,
            );
            await resolveProviderIdentity(provider, token, api.clientName);
            verified = true;
          } catch {
            /* Rejects are reported as a failed test, without sensitive provider details. */
          }
        }
        credentialTests.finish(session.id, testId, verified);
      }
      // The OAuth popup is a one-shot result signal. Browser status polling is authoritative.
      res
        .type('html')
        .send(
          '<!doctype html><title>Provider test completed</title>' +
            '<p>Return to ManatOS to view the credential-test result.</p>' +
            '<script>try{window.opener?.postMessage({type:"manatos:provider-credential-test-completed"},location.origin);window.close()}catch{}</script>',
        );
      return;
    }
    if (typeof req.query.error === 'string') return report(res, 'cancelled', challenge.attemptId);
    const code = typeof req.query.code === 'string' ? req.query.code : '';
    if (!code || code.length > 4096) return report(res, 'failed', challenge.attemptId);

    try {
      const selected = await configured(provider);
      if (!selected) return report(res, 'not-configured', challenge.attemptId);
      if (session.apiAccessToken || challenge.intent !== 'signin') {
        return report(res, 'already-signed-in', challenge.attemptId);
      }

      const token = await exchangeCode(
        selected,
        callbackUri(provider),
        code,
        challenge.codeVerifier,
      );
      const identity = await resolveProviderIdentity(provider, token, api.clientName);
      const linkedUserId = await api.resolveExternal(identity.provider, identity.subject);
      if (!linkedUserId) return report(res, 'unlinked', challenge.attemptId);

      const login = await api.trustedSession(linkedUserId, provider);
      if (login.user.id !== linkedUserId) throw new Error('API identity mismatch.');
      // Cancellation or Sign Out may have occurred during provider/API awaits.
      if (
        !workflows.sessions.read(cookie) ||
        challenges.wasCanceled(session.id, provider, challenge.attemptId)
      )
        return report(res, 'cancelled', challenge.attemptId);
      const issued = workflows.establishExternal(cookie, login, provider);
      challenges.revokeSession(session.id);
      res.cookie(COOKIE, issued.cookieValue, {
        ...options,
        maxAge: Math.max(1, issued.expiresAt - Date.now()),
      });
      report(res, 'success', challenge.attemptId);
    } catch {
      // Fail closed: never issue a browser session on an unsuccessful callback.
      report(res, 'failed', challenge.attemptId);
    }
  });

  return router;
}
