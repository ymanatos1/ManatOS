import { passwordRecoveryRequestIdentityText } from '../../popups/auth/reset-password-definition.js';
import type { ApiHandler, ExternalProviderCatalogue } from '../../api/apiHandler.js';
import { UiBrowserAuthError } from '../../browser/auth-client.js';
import type { UiPublicExternalAuthProvider } from '../../popups/popup-definition.js';
import type { UiPopupLevel } from '../../popups/popup-contracts.js';
import type { UiSurfaceHandle, UiSurfaceManager } from '../../runtime/surface/uiSurfaceManager.js';
import type { FlowExecution, FlowStepDefinition } from '../flowRunner.js';
import type { SessionHandler } from './sessionHandler.js';

/** Same configured-provider catalogue for ordinary Sign In and ReSignIn. */
export async function loadSignInExternalProviders(
  api: ApiHandler,
  signal?: AbortSignal,
): Promise<readonly UiPublicExternalAuthProvider[]> {
  const catalogue = await api.get<ExternalProviderCatalogue>(
    '/api/v1/public/external-auth-providers',
    { background: true, signal },
  );
  const availability = await api
    .externalHostAvailability({ background: true, signal })
    .catch(() => ({ enabled: false }));
  return catalogue.providers.map((provider) => ({
    ...provider,
    hostAvailable: availability.enabled,
  }));
}

/** Expected credential/provider denials stay inline; technical failures also use ErrorInfo.
 * Do not replay authentication implicitly, even when a session write may have succeeded. */
export function showSignInFailure(
  surfaces: UiSurfaceManager,
  popup: UiSurfaceHandle,
  error: unknown,
  external = false,
  inlineOnly = false,
): void {
  if (!popup.isOpen()) return;
  const message = error instanceof Error ? error.message : 'Sign In failed.';
  popup.setNotice(message, 'danger');
  const technical =
    error instanceof UiBrowserAuthError ? error.status >= 500 || error.status < 400 : !external;
  if (!technical || inlineOnly) return;
  surfaces.open('message.error', {
    params: {
      caption: { EN: 'Sign in failed', EL: 'Η σύνδεση απέτυχε' },
      illustration: '/_manatos/pages/messages/assets/error-illustration.svg',
      contentPage: { folder: 'messages', name: 'ErrorInfo' },
      text: message,
      errorInfo: { userMessage: message, retryable: false },
      buttons: [{ id: 'ok', label: { EN: 'OK', EL: 'Εντάξει' } }],
    },
    allowXClosure: true,
    allowBackdropClosure: false,
  });
}

/** Hardcoded Sign In business steps; all surface interaction is through UiSurfaceManager. */
export class SignInFlow {
  private providerRequest: AbortController | null = null;
  private externalSignInRequest: AbortController | null = null;
  private authenticated = false;

  constructor(
    private readonly isSignedIn: () => boolean,
    private readonly surfaces: UiSurfaceManager,
    private readonly api: ApiHandler,
    private readonly session: SessionHandler,
  ) {}

  steps(): readonly FlowStepDefinition[] {
    return [
      { id: 'checkSignedIn', run: () => (this.checkSignedIn() ? { stop: true } : undefined) },
      {
        id: 'openSignInPopup',
        children: [
          'loadExternalProviders',
          'signIn',
          'externalProvider',
          'sendInstructions',
          'popupDisposing',
        ],
        run: (execution) => this.openSignInPopup(execution),
      },
    ];
  }

  afterCompletion(): void {
    if (this.authenticated) this.session.afterSignIn?.();
  }

  private checkSignedIn(): boolean {
    return this.isSignedIn();
  }

  private openSignInPopup(execution: FlowExecution): Promise<void> {
    const popup = this.surfaces.open('auth.signin', {
      flow: execution.surfaceFlow(execution.stepPath('openSignInPopup'), {
        externalProvider: 'auth.signin.externalProviderClicked',
        signin: 'auth.signin.signInClicked',
        sendInstructions: 'auth.signin.sendInstructionsClicked',
      }),
      allowXClosure: true,
      allowBackdropClosure: false,
    });
    execution.wait('openSignInPopup');

    return new Promise<void>((resolve) => {
      const unsubscribe = execution.bindSurfaceEvents(popup, 'openSignInPopup', {
        shown: {
          step: 'loadExternalProviders',
          run: () => this.loadExternalProvidersStep(popup),
        },
        'auth.signin.signInClicked': {
          step: 'signIn',
          run: (level) => this.signInStep(popup, level),
        },
        'auth.signin.externalProviderClicked': {
          step: 'externalProvider',
          run: (level) => this.externalProviderStep(popup, level),
        },
        'auth.signin.sendInstructionsClicked': {
          step: 'sendInstructions',
          run: (level) => this.sendInstructionsStep(popup, level, execution),
        },
        disposing: {
          step: 'popupDisposing',
          run: () => {
            this.providerRequest?.abort();
            this.externalSignInRequest?.abort();
            // Read final #control.result/#data synchronously before the CTX level disappears.
            unsubscribe();
            resolve();
          },
        },
      });
    });
  }

  /** Sensitive password comes exclusively from the native credential input. */
  private async signInStep(popup: UiSurfaceHandle, level: UiPopupLevel): Promise<void> {
    if (
      !popup.isOpen() ||
      level.state.rules.canSubmit !== true ||
      level.state.busy ||
      this.externalSignInRequest
    )
      return;
    const values = popup.readSignInCredentials();
    if (!values) return;
    popup.setBusy(true);
    popup.setNotice(null);
    try {
      const user = await this.api.signIn(values.identity, values.password);
      await this.session.signedIn(user);
      this.authenticated = true;
      if (popup.isOpen()) popup.close();
    } catch (error) {
      if (popup.isOpen()) {
        popup.setBusy(false);
        showSignInFailure(this.surfaces, popup, error);
      }
    } finally {
      if (popup.isOpen()) popup.setBusy(false);
    }
  }

  private async externalProviderStep(popup: UiSurfaceHandle, level: UiPopupLevel): Promise<void> {
    if (!popup.isOpen() || this.externalSignInRequest) return;
    const selected = level.data.selection.externalProviderId;
    const providers = level.data.resources.runtime.externalAuthProviders;
    if (!selected || !Array.isArray(providers)) return;
    const provider = (providers as UiPublicExternalAuthProvider[]).find(
      (candidate) =>
        candidate.provider === selected &&
        candidate.registered &&
        candidate.enabled &&
        candidate.configured &&
        candidate.hostAvailable !== false,
    );
    if (!provider) return;
    const request = new AbortController();
    this.externalSignInRequest = request;
    // Leave the normal Sign In Cancel action active while the provider window is open.
    popup.setNotice('Complete authentication in the provider window, or Cancel to return.');
    try {
      const session = await this.api.startExternalSignIn(selected, request.signal);
      if (!popup.isOpen() || request.signal.aborted) return;
      await this.session.signedIn(session.user, session.authMethod);
      this.authenticated = true;
      if (popup.isOpen()) popup.close();
    } catch (error) {
      if (popup.isOpen() && !request.signal.aborted)
        showSignInFailure(this.surfaces, popup, error, true);
    } finally {
      if (this.externalSignInRequest === request) this.externalSignInRequest = null;
    }
  }

  private async sendInstructionsStep(
    popup: UiSurfaceHandle,
    level: UiPopupLevel,
    execution: FlowExecution,
  ): Promise<void> {
    if (!popup.isOpen() || level.state.rules.canRequestRecovery !== true) return;
    const identity = level.data.fields.recoveryIdentity?.value?.trim();
    if (!identity) return;
    while (popup.isOpen()) {
      popup.setBusy(true);
      try {
        await this.api.requestPasswordRecovery(identity);
        if (!popup.isOpen()) return;
        popup.setBusy(false);
        await this.showAlert({
          caption: {
            EN: 'Password instructions requested',
            EL: 'Ζητήθηκαν οδηγίες κωδικού πρόσβασης',
          },
          illustration: '/_manatos/pages/messages/assets/password-instructions.png',
          text: {
            EN: 'If an eligible account matches, password instructions have been sent to its registered email address.',
            EL: 'Εάν υπάρχει αντίστοιχος επιλέξιμος λογαριασμός, οι οδηγίες κωδικού πρόσβασης έχουν σταλεί στην καταχωρισμένη διεύθυνση email.',
          },
          accountIdentity: passwordRecoveryRequestIdentityText(identity),
          buttons: [{ id: 'ok', label: { EN: 'OK', EL: 'Εντάξει' } }],
        });
        if (popup.isOpen()) popup.close();
        return;
      } catch (error) {
        if (!popup.isOpen()) return;
        popup.setBusy(false);
        const decision = await this.showError(popup, execution, 'sendInstructions', error);
        if (decision !== 'retry') {
          if (popup.isOpen()) popup.close();
          return;
        }
      }
    }
  }

  /** A nested ErrorInfo surface returns a decision; it never performs Retry itself. */
  private showError(
    owner: UiSurfaceHandle,
    execution: FlowExecution,
    originatingStep: string,
    error: unknown,
  ): Promise<'retry' | 'cancel'> {
    if (!owner.isOpen()) return Promise.resolve('cancel');
    const message =
      error instanceof Error ? error.message : 'The operation could not be completed.';
    const retryable = !(
      error instanceof UiBrowserAuthError &&
      (error.code === 'RECOVERY_NOT_CONFIGURED' || error.status === 429)
    );
    const child = this.surfaces.open('message.error', {
      params: {
        caption: { EN: 'Operation failed', EL: 'Η ενέργεια απέτυχε' },
        illustration: '/_manatos/pages/messages/assets/error-illustration.svg',
        contentPage: { folder: 'messages', name: 'ErrorInfo' },
        text: message,
        errorInfo: { userMessage: message, retryable },
        buttons: retryable
          ? [
              { id: 'cancel', label: { EN: 'Cancel', EL: 'Άκυρον' } },
              { id: 'retry', label: { EN: 'Retry', EL: 'Επανάληψη' } },
            ]
          : [{ id: 'ok', label: { EN: 'OK', EL: 'Εντάξει' } }],
      },
      flow: execution.surfaceFlow(
        execution.stepPath('openSignInPopup', originatingStep),
        retryable ? { retry: 'auth.error.retryClicked' } : {},
      ),
      allowXClosure: true,
      allowBackdropClosure: false,
    });
    return new Promise((resolve) => {
      let decision: 'retry' | 'cancel' = 'cancel';
      const unsubscribe = child.onEvent((event) => {
        if (retryable && event === 'auth.error.retryClicked') {
          decision = 'retry';
          child.close();
        } else if (event === 'disposing') {
          unsubscribe();
          resolve(decision);
        }
      });
    });
  }

  private showAlert(params: Readonly<Record<string, unknown>>): Promise<void> {
    const child = this.surfaces.open('message.alert', {
      params: {
        ...params,
        illustration:
          params['illustration'] ?? '/_manatos/pages/messages/assets/info-illustration.svg',
        contentPage: params['contentPage'] ?? { folder: 'messages', name: 'Alert' },
      },
      allowXClosure: true,
      allowBackdropClosure: false,
    });
    return new Promise((resolve) => {
      const unsubscribe = child.onEvent((event) => {
        if (event === 'disposing') {
          unsubscribe();
          resolve();
        }
      });
    });
  }

  private async loadExternalProvidersStep(popup: UiSurfaceHandle): Promise<void> {
    if (!popup.isOpen()) return;
    const request = new AbortController();
    this.providerRequest = request;
    popup.setResourceStatus('externalAuthProviders', 'loading');
    try {
      const providers = await this.api.execute(
        async () => {
          return loadSignInExternalProviders(this.api, request.signal);
        },
        { presentation: { title: 'Loading external authentication providers' } },
      );
      if (!popup.isOpen()) return;
      popup.setResource('externalAuthProviders', providers);
      popup.setResourceStatus('externalAuthProviders', 'ready');
    } catch (error) {
      if (!popup.isOpen() || request.signal.aborted) return;
      popup.setResourceStatus(
        'externalAuthProviders',
        'error',
        'External providers could not be loaded.',
      );
      console.warn('[SignInFlow] Could not load external providers', error);
    } finally {
      if (this.providerRequest === request) this.providerRequest = null;
    }
  }
}
