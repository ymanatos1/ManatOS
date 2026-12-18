import { fetchUiHostTransport, uiRetryAfterSeconds } from '../host-transport.js';
import { UiTransportFailure, type UiTransportExchange } from '../../api/transport-failure.js';
import type { PasswordRecoveryInspection, UiAuthenticationMethod } from '@manatos/shared/modern';
import { signAuthClientIp } from '@manatos/shared/node';

import { AuthApiFailure, type AuthApiPort, type AuthPublicUser } from './workflows.js';
import type { RuntimeOAuthProvider } from './oauth-providers.js';

type ApiEnvelope<T> = {
  success: true;
  data: T;
};

/** Server-to-server API gateway. Bearer tokens never reach Angular. */
export class UiHostAuthApi implements AuthApiPort {
  constructor(
    private readonly baseUrl: string,
    private readonly authDelegationSecret: string,
    private readonly internalApiKey: string | undefined,
    readonly clientName: string,
  ) {}

  /**
   * Authenticate through the public API.
   *
   * Sign the original browser IP alongside this precise request.
   * The API validates the signature before applying its IP limits.
   *
   * The secret and signed headers never pass through Angular.
   */
  login(identity: string, password: string, clientIp: string) {
    const path = '/api/v1/auth/login';
    const body = { identity, password };

    return this.request<{
      accessToken: string;
      expiresAt: string;
      user: AuthPublicUser;
    }>(
      path,
      'POST',
      body,
      undefined,
      signAuthClientIp(this.authDelegationSecret, clientIp, 'POST', path, body),
    );
  }

  currentUser(accessToken: string, identityOnly = false) {
    return this.request<AuthPublicUser>(
      '/api/v1/auth/me' + (identityOnly ? '?view=session' : ''),
      'GET',
      undefined,
      accessToken,
    );
  }

  /** Public registration: API remains authoritative for Guest creation and uniqueness. */
  async registerGuest(
    name: string,
    email: string,
    password: string,
    clientIp: string,
  ): Promise<AuthPublicUser> {
    const notConfigured = () =>
      new AuthApiFailure(
        503,
        'REGISTRATION_NOT_CONFIGURED',
        'Email registration is not configured. Contact your ManatOS administrator.',
      );
    if (!this.internalApiKey) throw notConfigured();
    const path = '/api/v1/auth/register';
    const body = { name, email, password };
    try {
      return await this.request<AuthPublicUser>(path, 'POST', body, undefined, {
        ...signAuthClientIp(this.authDelegationSecret, clientIp, 'POST', path, body),
        'x-internal-api-key': this.internalApiKey,
      });
    } catch (error) {
      if (error instanceof AuthApiFailure && error.status === 403 && error.code === 'FORBIDDEN')
        throw notConfigured();
      throw error;
    }
  }

  sendRegistrationEmail(
    userId: string,
    verificationUrl: string,
    expectedEmail: string,
  ): Promise<null> {
    return this.internal('/api/v1/internal/email/verification', 'POST', {
      userId,
      verificationUrl,
      expectedEmail,
    });
  }

  markEmailVerified(userId: string, expectedEmail: string): Promise<AuthPublicUser> {
    return this.internal(
      '/api/v1/internal/SysUsers/' + encodeURIComponent(userId) + '/email-verified',
      'PUT',
      { source: 'internal', expectedEmail },
    );
  }

  /** Trusted UI-server operations: no API key or credentials enter Angular. */
  async runtimeProviders(): Promise<RuntimeOAuthProvider[]> {
    const data = await this.internal<{
      items: RuntimeOAuthProvider[];
    }>('/api/v1/internal/external-auth-providers/runtime');
    return data.items;
  }

  /** Trusted Admin-only test material. Never sent to browser or CTX. */
  storedCredentialMaterial(
    accessToken: string,
    recordId: string,
    platformId?: string,
  ): Promise<{
    provider: string;
    clientId: string;
    clientSecret: string;
    secretUpdatedAt: string;
    tenant?: string;
  }> {
    if (!/^[0-9a-f-]{36}$/i.test(recordId) || !this.internalApiKey)
      throw new AuthApiFailure(403, 'CREDENTIAL_ACCESS_DENIED', 'Credential testing unavailable.');
    return this.request(
      `/api/v1/internal/external-auth-providers/${encodeURIComponent(recordId)}/credentials-for-test`,
      'GET',
      undefined,
      accessToken,
      {
        'x-internal-api-key': this.internalApiKey,
        ...(platformId ? { 'x-manatos-platform-id': platformId } : {}),
      },
    );
  }

  async resolveExternal(provider: string, subject: string): Promise<string | null> {
    const result = await this.internal<{ userId: string; enabled: boolean } | null>(
      '/api/v1/internal/external-identities/resolve?' +
        new URLSearchParams({ provider, subject }).toString(),
    );
    // Disabled/revoked provider links must never authenticate.
    return result?.enabled === true ? result.userId : null;
  }

  async trustedSession(
    userId: string,
    authMethod: UiAuthenticationMethod | null = null,
  ): Promise<{
    accessToken: string;
    expiresAt: string;
    user: AuthPublicUser;
  }> {
    return this.internal('/api/v1/internal/auth/session', 'POST', {
      userId,
      authMethod,
      clientName: `${this.clientName} external provider`,
    });
  }

  private async internal<T>(
    path: string,
    method: 'GET' | 'POST' | 'PUT' = 'GET',
    body?: unknown,
  ): Promise<T> {
    if (!this.internalApiKey) {
      throw new AuthApiFailure(503, 'OAUTH_NOT_CONFIGURED', 'External login is not configured.');
    }
    return this.request<T>(path, method, body, undefined, {
      'x-internal-api-key': this.internalApiKey,
    });
  }

  /** Only the trusted Node host can request recovery credentials and email delivery. */
  requestPasswordRecovery(identity: string, uiOrigin: string): Promise<null> {
    return this.internal('/api/v1/internal/auth/password-recovery/request', 'POST', {
      identity,
      uiOrigin,
    });
  }

  inspectPasswordRecovery(token: string): Promise<PasswordRecoveryInspection> {
    return this.internal('/api/v1/internal/auth/password-recovery/inspect', 'POST', { token });
  }

  completePasswordRecovery(token: string, password: string): Promise<null> {
    return this.internal('/api/v1/internal/auth/password-recovery/complete', 'POST', {
      token,
      password,
    });
  }

  /** Binary user photo. The API enforces its existing SysUser read policy. */
  async userPhoto(
    accessToken: string,
    userId: string,
    platformId?: string,
  ): Promise<{ bytes: Buffer; contentType: string } | null> {
    let exchange: UiTransportExchange;
    try {
      exchange = await fetchUiHostTransport(
        'host-auth',
        this.baseUrl + `/api/v1/SysUsers/${encodeURIComponent(userId)}/$picture/photo`,
        {
          headers: {
            authorization: `Bearer ${accessToken}`,
            'x-client-name': this.clientName,
            ...(platformId ? { 'x-manatos-platform-id': platformId } : {}),
          },
          signal: AbortSignal.timeout(15000),
        },
      );
    } catch (error) {
      if (!(error instanceof UiTransportFailure)) throw error;
      throw new AuthApiFailure(503, 'API_UNAVAILABLE', 'Profile image service unavailable.');
    }

    const { response } = exchange;
    if (response.status === 404 || response.status === 403) return null;
    if (!response.ok) {
      throw new AuthApiFailure(
        response.status,
        'PICTURE_UNAVAILABLE',
        'Profile image unavailable.',
        uiRetryAfterSeconds(response),
      );
    }

    const contentType = response.headers.get('content-type')?.split(';')[0]?.trim() ?? '';
    if (!['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(contentType)) return null;
    const bytes = Buffer.from(
      await exchange
        .read((value) => value.arrayBuffer())
        .catch((error) => {
          if (!(error instanceof UiTransportFailure)) throw error;
          throw new AuthApiFailure(503, 'API_UNAVAILABLE', 'Profile image service unavailable.');
        }),
    );
    if (bytes.length === 0 || bytes.length > 5 * 1024 * 1024) return null;
    return { bytes, contentType };
  }

  changePassword(
    accessToken: string,
    currentPassword: string | undefined,
    newPassword: string,
  ): Promise<unknown> {
    return this.request(
      '/api/v1/auth/password',
      'PUT',
      { currentPassword, newPassword },
      accessToken,
    );
  }

  async logout(accessToken: string): Promise<void> {
    await this.request('/api/v1/auth/logout', 'POST', undefined, accessToken);
  }

  private async request<T>(
    path: string,
    method: 'GET' | 'POST' | 'PUT',
    body?: unknown,
    accessToken?: string,
    additionalHeaders: Record<string, string> = {},
  ): Promise<T> {
    let exchange: UiTransportExchange;

    try {
      exchange = await fetchUiHostTransport('host-auth', this.baseUrl + path, {
        method,
        headers: {
          accept: 'application/json',
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
          ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
          'x-client-name': this.clientName,
          ...additionalHeaders,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(15000),
      });
    } catch (error) {
      if (!(error instanceof UiTransportFailure)) throw error;
      throw new AuthApiFailure(
        503,
        'API_UNAVAILABLE',
        'The authentication service is currently unavailable.',
      );
    }

    const { response } = exchange;
    if (!response.ok) {
      let code = 'AUTH_FAILED';

      try {
        const payload = (await exchange.read((value) => value.json())) as {
          error?: { code?: string };
        };
        code = payload.error?.code ?? code;
      } catch {
        // Missing or malformed API error document.
      }

      /**
       * Preserve authoritative API throttling.
       *
       * The API may reject a request even when the UI host has
       * not reached its own independent rate limits.
       */
      const retryAfterSeconds = uiRetryAfterSeconds(response);

      const message =
        code === 'AUTH_RATE_LIMITED'
          ? 'Too many authentication attempts. Please try again later.'
          : code === 'EMAIL_NOT_VERIFIED'
            ? 'Your email address must be verified before you can sign in.'
            : response.status === 401 || response.status === 400
              ? 'The supplied credentials could not be verified.'
              : 'The authentication request could not be completed.';

      throw new AuthApiFailure(response.status, code, message, retryAfterSeconds);
    }

    let data: ApiEnvelope<T>;

    try {
      data = (await exchange.read((value) => value.json())) as ApiEnvelope<T>;
    } catch (error) {
      if (error instanceof UiTransportFailure)
        throw new AuthApiFailure(
          503,
          'API_UNAVAILABLE',
          'The authentication service is currently unavailable.',
        );
      throw new AuthApiFailure(
        502,
        'INVALID_API_RESPONSE',
        'The authentication service returned an invalid response.',
      );
    }

    if (data.success !== true || data.data === undefined) {
      throw new AuthApiFailure(
        502,
        'INVALID_API_RESPONSE',
        'The authentication service returned an invalid response.',
      );
    }

    return data.data;
  }
}
