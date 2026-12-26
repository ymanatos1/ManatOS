import { uiAuthTabUrl } from './auth-tab.js';
import { PROVIDER_CREDENTIAL_SAVING_OPERATION } from '@manatos/shared/modern';
import { UiBrowserAuthError, type UiBrowserAuthClient } from './auth-client.js';
import type { UiBusyRuntime } from '../runtime/ui-busy-runtime.js';

/** EJS0 credential workflow: the inputs own plaintext; this state contains facts only. */
type CredentialState = {
  recordKey: string;
  action: 'unchanged' | 'replace' | 'remove';
  proofId: string | null;
  verified: boolean;
  revision: number;
  busy: boolean;
  cancelTest?: () => void;
};

type CredentialInputs = { clientId: HTMLInputElement; clientSecret: HTMLInputElement };
type MountedControls = {
  key: string;
  clientId: HTMLInputElement;
  clientSecret: HTMLInputElement;
  onInput: (event: Event) => void;
};
type RestoreOperation = (
  key: string,
) => Readonly<{ input: Readonly<Record<string, unknown>>; ready: boolean }> | undefined;
type StageOperation = (
  key: string,
  input: Readonly<Record<string, unknown>> | null,
  ready?: boolean,
) => boolean;
const stageOperations = new WeakMap<HTMLElement, StageOperation>();
const states = new WeakMap<HTMLElement, CredentialState>();
const mounted = new WeakMap<HTMLElement, MountedControls>();

function entryHost(element: HTMLElement): HTMLElement | null {
  return element.closest<HTMLElement>('[data-entry-page-host], .manatos-entry-page-host');
}

function recordKey(host: HTMLElement): string {
  const id = host.dataset['entryRecordId'];
  return JSON.stringify([
    host.dataset['entryProvider'] ?? '',
    id === 'new' ? '' : (id ?? ''),
    host.dataset['entryTenant'] ?? '',
    host.dataset['entrySecretUpdatedAt'] ?? '',
    host.dataset['entryCredentialsVerifiedAt'] ?? '',
  ]);
}

function inputs(host: HTMLElement): CredentialInputs | null {
  const clientId = host.querySelector<HTMLInputElement>('[data-entry-workflow-input="clientId"]');
  const clientSecret = host.querySelector<HTMLInputElement>(
    '[data-entry-workflow-input="clientSecret"]',
  );
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

function storedPair(host: HTMLElement): boolean {
  return Boolean(host.dataset['entryClientId']) && host.dataset['entryHasClientSecret'] === 'true';
}

function actionButton(host: HTMLElement, name: string): HTMLButtonElement | null {
  return host.querySelector<HTMLButtonElement>(`[data-entry-action="${name}"]`);
}

function canEdit(host: HTMLElement): boolean {
  const change = actionButton(host, 'changeCredentials');
  return host.dataset['entrySaving'] !== 'true' && !!change && !change.disabled;
}

/** The ordinary stored boolean remains authoritative; this screen indicator
 * reflects the current unsaved credential transaction, just as EJS0 does. */
function verificationIndicator(host: HTMLElement, verified: boolean): void {
  const field = host.querySelector<HTMLElement>(
    '[data-entry-readonly-field="credentialsVerified"]',
  );
  const value = field?.querySelector<HTMLElement>('.manatos-entry-readonly-value');
  if (!value) return;
  let badge = value.querySelector<HTMLElement>('[data-entry-credential-verification]');
  if (!badge) {
    badge = value.ownerDocument.createElement('span');
    badge.dataset['entryCredentialVerification'] = '';
    value.append(badge);
  }
  for (const child of Array.from(value.children)) {
    if (
      child !== badge &&
      !child.matches('[data-entry-field-tools-slot], manatos-field-tools-menu')
    )
      (child as HTMLElement).hidden = true;
  }
  badge.className = `badge rounded-pill ${verified ? 'text-bg-success' : 'text-bg-secondary'}`;
  badge.textContent = verified ? 'Yes' : 'No';
}

function feedback(host: HTMLElement, message: string, error = false): HTMLElement | null {
  const row = actionButton(host, 'removeCredentials')?.closest<HTMLElement>(
    '[data-entry-group-kind="inline"]',
  );
  if (!row) return null;
  let node = row.querySelector<HTMLElement>('[data-credential-workflow-status]');
  if (!node) {
    node = row.ownerDocument.createElement('span');
    node.dataset['credentialWorkflowStatus'] = '';
    node.setAttribute('role', 'status');
    row.append(node);
  }
  node.className = error ? 'small text-danger' : 'small text-muted';
  node.textContent = message;
  return node;
}

function setButtonText(button: HTMLButtonElement, value: string): void {
  const text = Array.from(button.childNodes).find((node) => node.nodeType === 3);
  if (text) text.textContent = ` ${value}`;
  else button.append(button.ownerDocument.createTextNode(` ${value}`));
}

/** Refresh only transient controls. Metadata/CTX continues to own permissions. */
function refresh(host: HTMLElement): void {
  const controls = inputs(host);
  const state = states.get(host);
  if (!controls || !state) return;
  const change = actionButton(host, 'changeCredentials');
  const verify = actionButton(host, 'verifyCredentials');
  const remove = actionButton(host, 'removeCredentials');
  const stored = storedPair(host);
  const creating = !host.dataset['entryRecordId'] || host.dataset['entryRecordId'] === 'new';
  const editable = canEdit(host);
  const changing = !stored || state.action !== 'unchanged';
  const removed = state.action === 'remove';
  controls.clientId.readOnly = !editable || !changing || state.busy;
  controls.clientSecret.disabled = !editable || !changing || state.busy;
  controls.clientSecret.hidden = !changing;
  const secretDisplay = host.querySelector<HTMLElement>(
    '[data-entry-workflow-field="clientSecret"] [data-entry-workflow-display]',
  );
  if (secretDisplay) {
    secretDisplay.hidden = changing;
    const text = secretDisplay.querySelector<HTMLElement>('[data-entry-workflow-display-text]');
    if (text)
      text.textContent =
        host.dataset['entryHasClientSecret'] === 'true'
          ? 'Secret stored securely'
          : 'No secret stored';
  }
  const hint = host.querySelector<HTMLElement>(
    '[data-entry-workflow-field="clientSecret"] .form-text',
  );
  if (hint) hint.hidden = !changing;
  if (change) change.hidden = creating || !stored || changing;
  if (remove) {
    remove.hidden = creating || !stored;
    remove.disabled = !editable || state.busy;
  }
  const availablePair = Boolean(
    controls.clientId.value.trim() && controls.clientSecret.value.trim(),
  );
  const enabled = host.querySelector<HTMLInputElement>(
    '[data-entry-field="enabled"] input[type="checkbox"]',
  );
  const required =
    changing &&
    !removed &&
    (enabled?.checked === true ||
      Boolean(controls.clientId.value.trim() || controls.clientSecret.value.trim()));
  controls.clientId.required = editable && required;
  controls.clientSecret.required = editable && required;
  if (verify) {
    verify.hidden = false;
    verify.disabled = !editable || state.busy || removed || !(changing ? availablePair : stored);
    verify.dataset['providerTestStored'] = changing ? 'false' : 'true';
    setButtonText(
      verify,
      !changing && host.dataset['entryCredentialsVerified'] === 'true'
        ? 'Re-verify credentials'
        : 'Verify credentials',
    );
  }
  verificationIndicator(host, state.verified);
  const stage = stageOperations.get(host);
  if (stage) {
    const provider = host.dataset['entryProvider'] ?? '';
    if (state.action === 'remove')
      stage(PROVIDER_CREDENTIAL_SAVING_OPERATION, { action: 'remove' });
    else if (state.action === 'replace')
      stage(
        PROVIDER_CREDENTIAL_SAVING_OPERATION,
        {
          action: 'replace',
          proofId: state.proofId,
          provider,
          clientId: controls.clientId.value.trim(),
          clientSecret: controls.clientSecret.value,
          ...(provider === 'microsoft' ? { tenant: host.dataset['entryTenant'] || 'common' } : {}),
        },
        availablePair && !state.busy,
      );
    else if (state.proofId || state.busy)
      stage(
        PROVIDER_CREDENTIAL_SAVING_OPERATION,
        { action: 'verify', proofId: state.proofId },
        !!state.proofId && !state.busy,
      );
    else stage(PROVIDER_CREDENTIAL_SAVING_OPERATION, null);
  }
}

/** Called at the existing Entry presentation boundary by both renderers.
 * Values are never copied to CTX, generic Field state, or diagnostics. */
export function refreshEntryCredentialWorkflow(
  surface: HTMLElement,
  stage?: StageOperation,
  restore?: RestoreOperation,
): void {
  const host = surface.matches('.manatos-entry-page-host')
    ? surface
    : surface.querySelector<HTMLElement>('.manatos-entry-page-host');
  if (!host || host.dataset['entryEntityKey'] !== 'sys-ext-auth-providers') return;
  if (stage) stageOperations.set(host, stage);
  const controls = inputs(host);
  if (!controls || !actionButton(host, 'changeCredentials')) return;
  const key = recordKey(host);
  const existing = mounted.get(host);
  if (!existing || existing.key !== key || existing.clientId !== controls.clientId) {
    const previous = existing?.key === key ? states.get(host) : undefined;
    const previousId = previous ? existing!.clientId.value : '';
    const previousSecret = previous ? existing!.clientSecret.value : '';
    if (existing) {
      host.removeEventListener('input', existing.onInput);
      if (!previous) states.get(host)?.cancelTest?.();
      existing.clientSecret.value = '';
    }
    const state: CredentialState = previous ?? {
      recordKey: key,
      action: 'unchanged',
      proofId: null,
      verified: host.dataset['entryCredentialsVerified'] === 'true',
      revision: 0,
      busy: false,
    };
    const pending = !existing ? restore?.(PROVIDER_CREDENTIAL_SAVING_OPERATION)?.input : undefined;
    if (
      pending?.action === 'replace' &&
      pending.provider === host.dataset['entryProvider'] &&
      (pending.provider !== 'microsoft' ||
        pending.tenant === (host.dataset['entryTenant'] || 'common'))
    ) {
      state.action = 'replace';
      state.proofId = typeof pending.proofId === 'string' ? pending.proofId : null;
      state.verified = !!state.proofId;
    } else if (pending?.action === 'remove') {
      state.action = 'remove';
      state.verified = false;
    } else if (pending?.action === 'verify' && typeof pending.proofId === 'string') {
      state.proofId = pending.proofId;
      state.verified = true;
    }
    states.set(host, state);
    const restoringPair = !!pending && state.action === 'replace';
    controls.clientId.value = previous
      ? previousId
      : restoringPair && typeof pending.clientId === 'string'
        ? pending.clientId
        : (host.dataset['entryClientId'] ?? '');
    controls.clientSecret.value = previous
      ? previousSecret
      : restoringPair && typeof pending.clientSecret === 'string'
        ? pending.clientSecret
        : '';
    const onInput = (event: Event): void => {
      const target = event.target;
      if (
        !(target instanceof HTMLInputElement) ||
        (target !== controls.clientId && target !== controls.clientSecret)
      )
        return;
      if (!canEdit(host) || controls.clientId.readOnly) return;
      const current = states.get(host);
      if (!current) return;
      current.action = 'replace';
      current.proofId = null;
      current.verified = false;
      current.revision++;
      feedback(
        host,
        'Credential changes are pending. Verify before Save to store a verified pair.',
      );
      refresh(host);
    };
    host.addEventListener('input', onInput);
    mounted.set(host, {
      key,
      clientId: controls.clientId,
      clientSecret: controls.clientSecret,
      onInput,
    });
  }
  refresh(host);
}

/** Retire native inputs on the same Entry lifecycle as all other transient Fields. */
export function discardEntryCredentialTransaction(surface: HTMLElement): void {
  const host = surface.matches('.manatos-entry-page-host')
    ? surface
    : surface.querySelector<HTMLElement>('.manatos-entry-page-host');
  if (!host) return;
  const existing = mounted.get(host);
  if (existing) {
    host.removeEventListener('input', existing.onInput);
    existing.clientSecret.value = '';
  }
  states.get(host)?.cancelTest?.();
  const secret = inputs(host)?.clientSecret;
  if (secret) secret.value = '';
  states.delete(host);
  mounted.delete(host);
  stageOperations.delete(host);
  host.querySelector('[data-credential-workflow-status]')?.remove();
}

/** EJS0 OAuth behavior: popup only for the remote provider, status poll is
 * authoritative; cancellation, popup-close settlement and timeout are bounded. */
async function verify(
  host: HTMLElement,
  auth: UiBrowserAuthClient,
  provider: string,
  id: string,
  busy: UiBusyRuntime,
): Promise<void> {
  const state = states.get(host);
  const controls = inputs(host);
  if (!state || !controls || state.action === 'remove' || state.busy) return;
  const useStoredCredentials = state.action === 'unchanged' && storedPair(host);
  if (
    !useStoredCredentials &&
    (!controls.clientId.value.trim() || !controls.clientSecret.value.trim())
  ) {
    feedback(host, 'Enter both Client ID and Client secret before testing.', true);
    return;
  }
  // Must open synchronously in the click gesture, before the first await.
  const popup = window.open(
    '',
    'manatos-provider-credential-test',
    'popup,width=720,height=760,resizable=yes,scrollbars=yes',
  );
  if (!popup) {
    feedback(host, 'Allow popups for ManatOS to verify credentials.', true);
    return;
  }
  try {
    popup.document.title = 'Testing provider credentials';
    if (popup.document.body)
      popup.document.body.textContent = 'Preparing secure provider credential test…';
  } catch {
    /* The named OAuth window may already have navigated. */
  }
  let testId = '';
  let completed = false;
  let cancelled = false;
  let popupClosedAt: number | null = null;
  let returnObserved = false;
  let wake: (() => void) | null = null;
  const revision = ++state.revision;
  state.busy = true;
  state.proofId = null;
  const closePopup = (): void => {
    try {
      if (!popup.closed) popup.close();
    } catch {
      /* Cross-origin popup. */
    }
  };
  const cancel = (): void => {
    if (completed) return;
    cancelled = true;
    completed = true;
    closePopup();
    if (testId) void auth.cancelProviderCredentialTest(testId).catch(() => {});
    feedback(host, 'Credential test cancelled. Your entered values were kept.');
    wake?.();
  };
  state.cancelTest = cancel;
  const endBusy = busy.begin({
    title: 'Testing provider credentials',
    message: 'Complete authentication in the provider window.',
    icon: 'shield-check',
    actionLabel: 'Cancel test',
    onAction: cancel,
  });
  refresh(host);
  let returnListener: ((event: MessageEvent) => void) | null = null;
  try {
    const result = await auth.startProviderCredentialTest({
      provider,
      recordId: id,
      useStoredCredentials,
      ...(provider === 'microsoft' ? { tenant: host.dataset['entryTenant'] ?? 'common' } : {}),
      ...(!useStoredCredentials
        ? {
            clientId: controls.clientId.value.trim(),
            clientSecret: controls.clientSecret.value,
          }
        : {}),
    });
    testId = result.testId;
    if (!/^\/auth\/oauth\/[a-z]+\/credential-test\?testId=[0-9a-f-]{36}$/i.test(result.redirectUrl))
      throw new Error('Invalid credential test destination.');
    if (cancelled) return;
    popup.location.replace(uiAuthTabUrl(result.redirectUrl));
    feedback(host, 'Complete provider authentication in the popup…');
    // postMessage is a wake-up hint only. The server status remains authoritative.
    returnListener = (event: MessageEvent): void => {
      if (
        event.origin !== window.location.origin ||
        !event.data ||
        event.data.type !== 'manatos:provider-credential-test-result'
      )
        return;
      returnObserved = true;
      wake?.();
    };
    window.addEventListener('message', returnListener);
    const start = Date.now();
    while (!completed && Date.now() - start < 120_000) {
      await new Promise<void>((resolve) => {
        let done = false;
        const finish = (): void => {
          if (done) return;
          done = true;
          wake = null;
          resolve();
        };
        wake = finish;
        window.setTimeout(finish, popup.closed ? 350 : 750);
      });
      if (completed) break;
      if (
        !host.isConnected ||
        states.get(host) !== state ||
        state.revision !== revision ||
        recordKey(host) !== state.recordKey
      ) {
        completed = true;
        break;
      }
      try {
        const outcome = await auth.providerCredentialTestStatus(testId);
        if (completed || state.revision !== revision) break;
        if (outcome.status === 'verified' || outcome.status === 'failed') {
          completed = true;
          if (outcome.status === 'verified') {
            state.verified = true;
            state.proofId = outcome.verificationProofId ?? testId;
            feedback(
              host,
              useStoredCredentials
                ? 'Stored credentials passed this test. No Entry Save has occurred.'
                : 'Credentials verified. The replacement remains unsaved.',
            );
          } else feedback(host, outcome.message, true);
          break;
        }
      } catch {
        /* Transient status failure: keep polling. */
      }
      if (popup.closed) {
        popupClosedAt ??= Date.now();
        if (Date.now() - popupClosedAt >= 5_000) {
          completed = true;
          feedback(
            host,
            returnObserved
              ? 'The provider returned, but no final test result arrived. Retry; your values were kept.'
              : 'The provider window closed without a credential-test result. Retry; your values were kept.',
            true,
          );
        }
      } else popupClosedAt = null;
    }
    if (!completed && !cancelled)
      feedback(host, 'Credential test expired without a result. Your values were kept.', true);
  } catch (error) {
    if (!cancelled) {
      const reason =
        error instanceof UiBrowserAuthError
          ? error.message
          : error instanceof Error && error.message === 'Invalid credential test destination.'
            ? error.message
            : 'ManatOS could not complete the credential test.';
      feedback(host, `${reason} Your entered values were kept.`, true);
    }
  } finally {
    completed = true;
    endBusy();
    if (returnListener) window.removeEventListener('message', returnListener);
    closePopup();
    if (testId && (!state.verified || cancelled))
      void auth.cancelProviderCredentialTest(testId).catch(() => {});
    if (states.get(host) === state) {
      state.busy = false;
      state.cancelTest = undefined;
      refresh(host);
    }
  }
}

/** Three EJS0 commands; no credential-editing popup or independent Save path. */
export async function runEntryProviderCredentialAction(
  button: HTMLButtonElement,
  auth: UiBrowserAuthClient,
  busy: UiBusyRuntime,
): Promise<boolean> {
  const flow = button.dataset['entryAuthFlow'];
  if (!flow?.startsWith('auth.credentials.')) return false;
  const host = entryHost(button);
  if (!host || host.dataset['entryEntityKey'] !== 'sys-ext-auth-providers') return true;
  refreshEntryCredentialWorkflow(host);
  const state = states.get(host);
  const controls = inputs(host);
  if (!state || !controls || button.disabled || !canEdit(host) || state.busy) return true;
  const provider = host.dataset['entryProvider'] ?? '';
  if (!['google', 'microsoft', 'github', 'facebook'].includes(provider)) {
    feedback(host, 'Choose a provider before managing its credentials.', true);
    return true;
  }
  if (flow === 'auth.credentials.change') {
    state.action = 'replace';
    state.verified = false;
    state.proofId = null;
    state.revision++;
    controls.clientSecret.value = '';
    feedback(host, 'Enter the new Client ID and Client secret; nothing has been saved.');
    refresh(host);
    controls.clientId.focus();
  } else if (flow === 'auth.credentials.remove') {
    state.action = 'remove';
    state.verified = false;
    state.proofId = null;
    state.revision++;
    controls.clientId.value = '';
    controls.clientSecret.value = '';
    const enabled = host.querySelector<HTMLInputElement>(
      '[data-entry-field="enabled"] input[type="checkbox"]',
    );
    if (enabled?.checked && !enabled.disabled) {
      enabled.checked = false;
      enabled.dispatchEvent(new Event('change', { bubbles: true }));
    }
    feedback(
      host,
      'Credential removal is pending. Provider disabled in this Entry; only Save persists removal.',
    );
    refresh(host);
  } else if (flow === 'auth.credentials.verify') {
    const id = host.dataset['entryRecordId'];
    await verify(host, auth, provider, id === 'new' ? '' : (id ?? ''), busy);
  }
  return true;
}
