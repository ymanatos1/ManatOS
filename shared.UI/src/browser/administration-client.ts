import { uiAuthTabReady, uiAuthTabHeaders } from './auth-tab.js';
import {
  fetchUiTransport,
  UI_BROWSER_REQUEST_TIMEOUT_MS,
  withUiRequestDeadline,
  UiTransportFailure,
  type UiTransportExchange,
} from '../api/transport-failure.js';
import { uiBrowserApiHeaders } from './ui-platform-request.js';
import type { UiConfigurationSetting } from '../administration/configuration.js';
import type {
  UiStorageConfiguration,
  UiStorageDebugging,
  UiStorageSnapshot,
} from '../administration/storage.js';

type AdministrationMethod = 'GET' | 'PATCH' | 'POST' | 'DELETE';

type AdministrationEnvelope<T> = {
  success?: boolean;
  data?: T;
  error?: { code?: string; message?: string };
};

/**
 * Only the named target operations may cross the browser-to-host boundary.
 * The NG1 host independently checks the requested route and HTTP method.
 */
const STORAGE_TARGET_OPERATIONS = new Set([
  'test-connection',
  'databases',
  'database/inspect',
  'database/prepare',
  'schema/inspect',
  'schema/prepare',
]);

export class UiAdministrationFailure extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'UiAdministrationFailure';
  }
}

function administrationTransportError(error: UiTransportFailure): Error {
  return error.diagnostic.kind === 'aborted'
    ? error
    : new UiAdministrationFailure('HOST_UNAVAILABLE', 'Administration service unavailable.', 503, {
        cause: error,
      });
}

/**
 * Same-origin administration client used by Configuration and Storage surfaces.
 * Authentication stays in the NG1 host session; no bearer token is exposed here.
 */
export class UiBrowserAdministrationClient {
  constructor(
    private readonly base = '/_manatos/auth/admin',
    // Host session verification and the administration request can each
    // consume an upstream budget; CSRF is a separate exchange.
    private readonly timeoutMilliseconds = 45_000,
    private readonly csrfTimeoutMilliseconds = UI_BROWSER_REQUEST_TIMEOUT_MS,
  ) {}

  async configurations(signal?: AbortSignal): Promise<readonly UiConfigurationSetting[]> {
    const response = await this.request<{ items: UiConfigurationSetting[] }>(
      '/configuration',
      'GET',
      undefined,
      signal,
    );

    return response.items;
  }

  async setConfigurationValue(
    id: string,
    value: string,
    signal?: AbortSignal,
  ): Promise<UiConfigurationSetting> {
    this.requireConfigurationId(id);

    const response = await this.request<{ item: UiConfigurationSetting }>(
      `/configuration/${encodeURIComponent(id)}/value`,
      'PATCH',
      { value },
      signal,
    );

    return response.item;
  }

  async storage(signal?: AbortSignal): Promise<UiStorageSnapshot> {
    return this.request<UiStorageSnapshot>('/storage', 'GET', undefined, signal);
  }

  async addStorageConfiguration(
    body: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<UiStorageConfiguration> {
    const response = await this.request<{ item: UiStorageConfiguration }>(
      '/storage/configurations',
      'POST',
      body,
      signal,
    );

    return response.item;
  }

  async updateStorageConfiguration(
    id: string,
    body: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<UiStorageConfiguration> {
    const response = await this.request<{ item: UiStorageConfiguration }>(
      `/storage/configurations/${encodeURIComponent(id)}`,
      'PATCH',
      body,
      signal,
    );

    return response.item;
  }

  async deleteStorageConfiguration(id: string, signal?: AbortSignal): Promise<void> {
    await this.request(
      `/storage/configurations/${encodeURIComponent(id)}`,
      'DELETE',
      undefined,
      signal,
    );
  }

  async moveStorageConfiguration(
    id: string,
    direction: 'up' | 'down',
    signal?: AbortSignal,
  ): Promise<void> {
    await this.request(
      `/storage/configurations/${encodeURIComponent(id)}/order`,
      'PATCH',
      { direction },
      signal,
    );
  }

  /** Persist the complete list order atomically, matching the EJS0 drag/drop contract. */
  async reorderStorageConfigurations(ids: readonly string[], signal?: AbortSignal): Promise<void> {
    await this.request('/storage/configurations/order', 'PATCH', { ids: [...ids] }, signal);
  }

  async selectStorageConfiguration(configurationId: string, signal?: AbortSignal): Promise<void> {
    await this.request('/storage/current', 'PATCH', { configurationId }, signal);
  }

  async updateStorageDebugging(settings: UiStorageDebugging, signal?: AbortSignal): Promise<void> {
    await this.request('/storage/debugging', 'PATCH', settings, signal);
  }

  async storageTargetOperation<T>(
    operation: string,
    body: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<T> {
    if (!STORAGE_TARGET_OPERATIONS.has(operation)) {
      throw new Error('Unsupported storage target operation.');
    }

    return this.request<T>(`/storage/target/${operation}`, 'POST', body, signal);
  }

  private requireConfigurationId(id: string): void {
    if (!/^[0-9a-f-]{36}$/i.test(id)) {
      throw new Error('Invalid configuration identifier.');
    }
  }

  /**
   * The existing Auth endpoint supplies the CSRF token for the current session.
   * Obtain it for every mutation so renewing this tab’s session cannot leave a stale CSRF token.
   */
  private async readCsrfToken(signal?: AbortSignal): Promise<string> {
    const { response, envelope } = await this.send<{ csrfToken?: string }>(
      '/_manatos/auth/csrf',
      {
        credentials: 'same-origin',
        cache: 'no-store',
        signal,
        headers: uiBrowserApiHeaders({ accept: 'application/json' }),
      },
      this.csrfTimeoutMilliseconds,
    );
    const token = envelope.success === true ? envelope.data?.csrfToken : undefined;

    if (!response.ok || typeof token !== 'string' || !token) {
      throw new UiAdministrationFailure(
        'CSRF_UNAVAILABLE',
        'Session verification failed.',
        response.status,
      );
    }

    return token;
  }

  private async request<T>(
    path: string,
    method: AdministrationMethod,
    body?: unknown,
    signal?: AbortSignal,
  ): Promise<T> {
    const csrf = method === 'GET' ? undefined : await this.readCsrfToken(signal);
    const headers: Record<string, string> = {
      accept: 'application/json',
    };

    if (body !== undefined) {
      headers['content-type'] = 'application/json';
    }

    if (csrf) {
      headers['x-manatos-csrf'] = csrf;
    }

    const requestOptions: RequestInit = {
      method,
      credentials: 'same-origin',
      cache: 'no-store',
      signal,
      headers: uiBrowserApiHeaders(headers),
    };

    if (body !== undefined) {
      requestOptions.body = JSON.stringify(body);
    }

    const { response, envelope } = await this.send<T>(this.base + path, requestOptions);

    if (!response.ok || envelope.success !== true || envelope.data === undefined) {
      throw new UiAdministrationFailure(
        envelope.error?.code ?? 'ADMIN_FAILED',
        envelope.error?.message ?? 'Administration request failed.',
        response.status,
      );
    }

    return envelope.data;
  }

  /** Transport failures are distinct from API-reported authorization/validation errors. */
  private async send<T>(
    url: string,
    options: RequestInit,
    timeoutMilliseconds = this.timeoutMilliseconds,
  ): Promise<{ response: Response; envelope: AdministrationEnvelope<T> }> {
    const operation = async (signal: AbortSignal) => {
      await uiAuthTabReady();
      const exchange = await fetchUiTransport('browser-admin', url, {
        ...options,
        headers: uiAuthTabHeaders(options.headers),
        signal,
      });
      return { response: exchange.response, envelope: await this.readEnvelope<T>(exchange) };
    };
    try {
      return options.signal?.aborted
        ? await operation(options.signal)
        : await withUiRequestDeadline(options.signal ?? undefined, timeoutMilliseconds, operation);
    } catch (error) {
      throw error instanceof UiTransportFailure ? administrationTransportError(error) : error;
    }
  }

  private async readEnvelope<T>(exchange: UiTransportExchange): Promise<AdministrationEnvelope<T>> {
    try {
      const envelope = (await exchange.read((value) => value.json())) as AdministrationEnvelope<T>;
      if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope))
        throw new Error('Invalid administration response.');
      return envelope;
    } catch (error) {
      if (error instanceof UiTransportFailure) throw error;
      throw new UiAdministrationFailure(
        'INVALID_RESPONSE',
        'Invalid administration response.',
        502,
      );
    }
  }
}
