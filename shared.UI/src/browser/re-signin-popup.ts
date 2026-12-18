import type { UiAuthenticationMethod } from '@manatos/shared/modern';
import type { ApiHandler } from '../api/apiHandler.js';
import { loadSignInExternalProviders, showSignInFailure } from '../flows/auth/signinFlow.js';
import type { UiSurfaceHandle, UiSurfaceManager } from '../runtime/surface/uiSurfaceManager.js';
import type { UiSurfaceOpenOptions } from '../runtime/surface/invocation.js';

/** Only the existing same-owner recovery prompt can be shown over a suspended workspace. */
export function isUiOutageRecoveryPrompt(name: string, invocation: UiSurfaceOpenOptions): boolean {
  return (
    name === 'auth.signin' &&
    invocation.params?.authMode === 'resignin' &&
    invocation.params.outageRecovery === true
  );
}

/** One existing auth.signin popup; no second Flow, session owner or workspace. */
export function openReSignInPopup(
  surfaces: UiSurfaceManager,
  api: ApiHandler,
  options: {
    readonly username: string;
    readonly outageRecovery?: boolean;
    readonly method: UiAuthenticationMethod | null;
    /** The existing session owner checks identity, method and current authorization. */
    readonly verify: (isCurrent: () => boolean) => Promise<void>;
    /** Round 3 supplies verified provider-window continuation. */
    readonly externalProvider?: (provider: string, signal: AbortSignal) => Promise<void>;
    /** Allows the NG1 session to settle its pending cookie mutation before Sign Out. */
    readonly onPasswordAttempt?: (operation: Promise<void>) => void;
    readonly onVerified?: () => void;
    readonly onClosed?: () => void;
  },
): UiSurfaceHandle {
  const popup = surfaces.open('auth.signin', {
    params: {
      authMode: 'resignin',
      username: options.username,
      method: options.method,
      ...(options.outageRecovery ? { outageRecovery: true } : {}),
    },
    events: {
      signin: 'auth.resignin.submit',
      externalProvider: 'auth.resignin.provider',
      cancel: 'auth.resignin.cancel',
    },
    allowXClosure: true,
    allowBackdropClosure: false,
  });
  if (options.method === null)
    popup.setNotice('The original Sign In method is unavailable.', 'danger');

  let externalAttempt: AbortController | null = null;
  popup.onEvent((event, _path, level) => {
    if (event === 'disposing') {
      externalAttempt?.abort();
      options.onClosed?.();
    }
    if (event === 'shown') {
      popup.setResourceStatus('externalAuthProviders', 'loading');
      void api
        .execute(() => loadSignInExternalProviders(api))
        .then(
          (providers) => {
            if (!popup.isOpen()) return;
            popup.setResource('externalAuthProviders', providers);
            popup.setResourceStatus('externalAuthProviders', 'ready');
          },
          () => {
            if (popup.isOpen())
              popup.setResourceStatus(
                'externalAuthProviders',
                'error',
                'External providers are unavailable.',
              );
          },
        );
    }
    if (event === 'auth.resignin.submit' && options.method === 'password') {
      if (level.state?.busy === true) return;
      const credentials = popup.readSignInCredentials();
      if (!credentials || credentials.identity !== options.username || !credentials.password) {
        popup.setNotice('Enter your password to continue.', 'danger');
        return;
      }
      popup.setNotice(null);
      popup.setBusy(true);
      const attempt = (async () => {
        try {
          await api.signIn(options.username, credentials.password);
          if (!popup.isOpen()) return;
          await options.verify(() => popup.isOpen());
          options.onVerified?.();
          if (popup.isOpen()) {
            popup.setBusy(false);
            popup.close('flow');
          }
        } catch (error) {
          if (popup.isOpen()) {
            popup.setBusy(false);
            showSignInFailure(surfaces, popup, error, false, options.outageRecovery);
          }
        } finally {
          if (popup.isOpen()) popup.setBusy(false);
        }
      })();
      options.onPasswordAttempt?.(attempt);
    }
    if (event === 'auth.resignin.provider') {
      const provider = level.data.selection.externalProviderId;
      if (!provider || provider !== options.method) return;
      if (options.method === 'password' || externalAttempt) return;
      if (!options.externalProvider) {
        popup.setNotice('External provider continuation is unavailable.', 'danger');
        return;
      }
      const request = new AbortController();
      externalAttempt = request;
      // Do not mark the popup busy: Cancel/Sign Out must remain available.
      popup.setNotice('Complete authentication in the provider window, or Cancel to return.');
      void options
        .externalProvider(provider, request.signal)
        .then(
          () => {
            if (!request.signal.aborted && popup.isOpen()) {
              options.onVerified?.();
              popup.close('flow');
            }
          },
          (error: unknown) => {
            if (!request.signal.aborted && popup.isOpen())
              showSignInFailure(surfaces, popup, error, true, options.outageRecovery);
          },
        )
        .finally(() => {
          if (externalAttempt === request) externalAttempt = null;
        });
    }
    if (event === 'auth.resignin.cancel') popup.close('flow');
  });
  return popup;
}
