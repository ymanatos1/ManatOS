import type { RuntimeUserIdentity } from '@manatos/shared/modern';
import type { UiPublicExternalAuthProvider } from '../popups/popup-definition.js';
import type { UiBusyPresentation } from '../runtime/ui-busy-runtime.js';
import type { UiSurfaceManager } from '../runtime/surface/uiSurfaceManager.js';
import type { ManatosApiClient } from './api-client.js';
import type { UiBrowserAuthClient, UiBrowserAuthSession } from '../browser/auth-client.js';

/** Background calls opt out of the global spinner (e.g. heartbeat). */
export interface ApiCallOptions {
  readonly background?: boolean;
  /** Cancels this request when its owning Flow/surface ends. */
  readonly signal?: AbortSignal;
  readonly presentation?: UiBusyPresentation;
}

/**
 * Flow-facing API boundary. The transport remains the existing API client or
 * trusted same-origin UI-host Auth client; no secrets move into browser CTX.
 * Request deadlines belong to the existing exchange owners, not the Flow.
 * Every foreground call uses the same delayed, reference-counted busy runtime
 * displayed by the UI shell. A grouped operation can call individual methods
 * with background:true to keep one busy lease across several requests.
 */
export class ApiHandler {
  constructor(
    private readonly api: ManatosApiClient,
    private readonly auth: UiBrowserAuthClient,
    private readonly surfaces: UiSurfaceManager,
    private readonly accountChanged?: () => void,
  ) {}

  execute<T>(operation: () => Promise<T>, options: ApiCallOptions = {}): Promise<T> {
    return options.background
      ? operation()
      : this.surfaces.withBusy(operation, options.presentation);
  }

  get<T>(path: string, options: ApiCallOptions = {}): Promise<T> {
    return this.execute(async () => (await this.api.get<T>(path, options.signal)).data, options);
  }

  post<T>(path: string, body?: unknown, options: ApiCallOptions = {}): Promise<T> {
    return this.execute(
      async () => (await this.api.post<T>(path, body, options.signal)).data,
      options,
    );
  }

  put<T>(path: string, body?: unknown, options: ApiCallOptions = {}): Promise<T> {
    return this.execute(
      async () => (await this.api.put<T>(path, body, options.signal)).data,
      options,
    );
  }

  patch<T>(path: string, body?: unknown, options: ApiCallOptions = {}): Promise<T> {
    return this.execute(
      async () => (await this.api.patch<T>(path, body, options.signal)).data,
      options,
    );
  }

  delete<T>(path: string, options: ApiCallOptions = {}): Promise<T> {
    return this.execute(async () => (await this.api.delete<T>(path, options.signal)).data, options);
  }

  /** Auth operations use the trusted same-origin UI host, not the public API transport. */
  signIn(
    identity: string,
    password: string,
    options: ApiCallOptions = {},
  ): Promise<RuntimeUserIdentity> {
    return this.execute(() => this.auth.signIn(identity, password, options.signal), {
      ...options,
      presentation: options.presentation ?? { title: 'Signing in' },
    });
  }

  register(
    name: string,
    email: string,
    password: string,
    confirmation: string,
    options: ApiCallOptions = {},
  ) {
    return this.execute(
      () => this.auth.register(name, email, password, confirmation, options.signal),
      { ...options, presentation: options.presentation ?? { title: 'Creating account' } },
    );
  }

  requestPasswordRecovery(identity: string, options: ApiCallOptions = {}) {
    return this.execute(() => this.auth.requestPasswordRecovery(identity, options.signal), {
      ...options,
      presentation: options.presentation ?? { title: 'Requesting password instructions' },
    });
  }

  inspectPasswordRecovery(token: string, options: ApiCallOptions = {}) {
    return this.execute(() => this.auth.inspectPasswordRecovery(token, options.signal), options);
  }

  completePasswordRecovery(token: string, password: string, options: ApiCallOptions = {}) {
    return this.execute(() => this.auth.completePasswordRecovery(token, password, options.signal), {
      ...options,
      presentation: options.presentation ?? { title: 'Changing password' },
    });
  }

  changePassword(
    currentPassword: string | undefined,
    newPassword: string,
    options: ApiCallOptions = {},
  ) {
    return this.execute(
      () => this.auth.changePassword(currentPassword, newPassword, options.signal),
      { ...options, presentation: options.presentation ?? { title: 'Changing password' } },
    ).then((result) => {
      try {
        this.accountChanged?.();
      } catch {
        // Refresh cannot turn a committed password change into a failed command.
      }
      return result;
    });
  }

  startExternalSignIn(
    provider: string,
    signal?: AbortSignal,
  ): Promise<Extract<UiBrowserAuthSession, { status: 'authenticated' }>> {
    return this.auth.startExternalSignIn(provider, signal);
  }

  externalHostAvailability(options: ApiCallOptions = {}): Promise<{ enabled: boolean }> {
    return this.execute(() => this.auth.externalAvailability(options.signal), options);
  }
}

/** Shape of the existing anonymous-safe API catalogue (not an OAuth token). */
export interface ExternalProviderCatalogue {
  readonly providers: readonly UiPublicExternalAuthProvider[];
}
