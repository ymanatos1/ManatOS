import type { PasswordRecoveryIdentity } from '@manatos/shared/modern';
import { UiBrowserAuthError } from '../../browser/auth-client.js';
import { passwordRecoveryIdentityText } from '../../popups/auth/reset-password-definition.js';
import type { ApiHandler } from '../../api/apiHandler.js';
import type { UiPopupLevel } from '../../popups/popup-contracts.js';
import type { UiSurfaceHandle, UiSurfaceManager } from '../../runtime/surface/uiSurfaceManager.js';
import type { FlowExecution, FlowStepDefinition } from '../flowRunner.js';

/** Executes the emailed link without publishing its token or passwords into inspectable CTX. */
export class ResetPasswordFlow {
  private identity: PasswordRecoveryIdentity | null = null;

  constructor(
    private readonly surfaces: UiSurfaceManager,
    private readonly api: ApiHandler,
    private readonly token: string,
  ) {}

  steps(): readonly FlowStepDefinition[] {
    return [
      {
        id: 'checkToken',
        run: async () => {
          const result = this.token
            ? await this.api.inspectPasswordRecovery(this.token)
            : { valid: false as const };
          if (result?.valid === true && passwordRecoveryIdentityText(result.identity)) {
            const { accountName, username, email } = result.identity;
            this.identity = { accountName, username, email };
            return;
          }
          await this.invalidLink();
          return { stop: true };
        },
      },
      {
        id: 'openResetPasswordPopup',
        children: ['resetPassword', 'popupDisposing'],
        run: (execution) => this.openPopup(execution),
      },
    ];
  }

  private openPopup(execution: FlowExecution): Promise<void> {
    const popup = this.surfaces.open('auth.resetPassword', {
      params: { accountIdentity: this.identity },
      allowXClosure: true,
      allowBackdropClosure: false,
      flow: execution.surfaceFlow(execution.stepPath('openResetPasswordPopup'), {
        resetPassword: 'auth.resetPassword.submitted',
      }),
    });
    execution.wait('openResetPasswordPopup');
    return new Promise((resolve) => {
      const unsubscribe = execution.bindSurfaceEvents(popup, 'openResetPasswordPopup', {
        'auth.resetPassword.submitted': {
          step: 'resetPassword',
          run: (level) => this.reset(popup, level),
        },
        disposing: {
          step: 'popupDisposing',
          run: () => {
            unsubscribe();
            resolve();
          },
        },
      });
    });
  }

  private async reset(popup: UiSurfaceHandle, level: UiPopupLevel): Promise<void> {
    if (!popup.isOpen() || level.state.rules.canReset !== true) return;
    const credentials = popup.readResetPasswordCredentials();
    if (!credentials || credentials.password !== credentials.confirmation) return;
    popup.setBusy(true);
    try {
      await this.api.completePasswordRecovery(this.token, credentials.password);
      if (!popup.isOpen()) return;
      popup.setBusy(false);
      await this.alert(
        { EN: 'Password updated', EL: 'Ο κωδικός πρόσβασης ενημερώθηκε' },
        {
          EN: 'Your password was updated successfully.',
          EL: 'Ο κωδικός πρόσβασής σας ενημερώθηκε επιτυχώς.',
        },
        '/_manatos/pages/messages/assets/password-updated.png',
      );
      if (popup.isOpen()) popup.close();
    } catch (error) {
      if (!popup.isOpen()) return;
      popup.setBusy(false);
      if (error instanceof UiBrowserAuthError && error.code === 'INVALID_RESET_TOKEN') {
        this.identity = null;
        popup.close();
        await this.invalidLink();
        return;
      }
      const text =
        error instanceof Error
          ? error.message
          : {
              EN: 'Password could not be changed.',
              EL: 'Δεν ήταν δυνατή η αλλαγή του κωδικού πρόσβασης.',
            };
      await this.alert(
        { EN: 'Password reset failed', EL: 'Η επαναφορά κωδικού απέτυχε' },
        text,
        undefined,
        !(error instanceof UiBrowserAuthError) || error.status >= 500 || error.status < 400,
      );
    }
  }

  private invalidLink(): Promise<void> {
    return this.alert(
      { EN: 'Password link invalid', EL: 'Μη έγκυρος σύνδεσμος κωδικού πρόσβασης' },
      {
        EN: 'This password link is invalid or has expired.',
        EL: 'Ο σύνδεσμος κωδικού πρόσβασης δεν είναι έγκυρος ή έχει λήξει.',
      },
    );
  }

  private alert(
    caption: string | { EN: string; EL: string },
    text: string | { EN: string; EL: string },
    illustration?: string,
    technicalFailure = false,
  ): Promise<void> {
    const child = this.surfaces.open(technicalFailure ? 'message.error' : 'message.alert', {
      params: {
        caption,
        text,
        ...(this.identity ? { accountIdentity: passwordRecoveryIdentityText(this.identity) } : {}),
        ...(illustration ? { illustration } : {}),
        ...(technicalFailure ? { contentPage: { folder: 'messages', name: 'ErrorInfo' } } : {}),
        buttons: [{ id: 'ok', label: { EN: 'OK', EL: 'Εντάξει' } }],
      },
      allowXClosure: true,
      allowBackdropClosure: false,
    });
    return new Promise((resolve) => {
      const unsubscribe = child.onEvent((name) => {
        if (name === 'disposing') {
          unsubscribe();
          resolve();
        }
      });
    });
  }
}
