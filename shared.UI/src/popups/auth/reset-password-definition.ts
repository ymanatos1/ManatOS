import type { UiPopupDefinition, UiPopupFormattedText } from '../popup-definition.js';

/** Password-reset entry from an emailed link: token stays in Flow state, not UI CTX. */
export const RESET_PASSWORD_POPUP: UiPopupDefinition = {
  id: 'auth.resetPassword',
  recovery: 'excluded',
  presentation: { variant: 'reset' },
  showLanguageSelection: true,
  allowFontScale: true,
  allowDebugger: true,
  fields: [
    {
      id: 'password',
      label: '@CM.NewPassword',
      type: 'password',
      autocomplete: 'new-password',
      required: true,
      sensitive: true,
      minLength: 8,
      requiresAlpha: true,
      requiresNumber: true,
      requiresSymbol: true,
    },
    {
      id: 'confirmPassword',
      label: '@CM.ConfirmPassword',
      type: 'password',
      autocomplete: 'new-password',
      required: true,
      sensitive: true,
    },
  ],
  rules: [
    {
      id: 'canReset',
      expression:
        '#data.fields.password.lengthValid && #data.fields.password.hasAlpha && ' +
        '#data.fields.password.hasNumber && #data.fields.password.hasSymbol && ' +
        '#data.fields.confirmPassword.matches',
    },
  ],
  view: {
    id: 'reset',
    title: {
      title: '@CM.SetOrResetPassword',
      subtitle: '@CM.ChooseNewAccountPassword',
      icon: 'bi-key',
    },
    content: [
      {
        id: 'reset-password-intro',
        kind: 'intro',
        page: { folder: 'auth', name: 'ResetPassword' },
      },
      {
        id: 'reset-password-section',
        kind: 'section',
        icon: 'bi-shield-lock',
        heading: '@CM.PasswordDetails',
        description: '@CM.EnterConfirmNewPassword',
        children: [
          {
            id: 'reset-password-credentials',
            kind: 'auth-credentials',
            mode: 'reset',
            fieldIds: ['password', 'confirmPassword'],
          },
        ],
      },
      { id: 'reset-password-notice', kind: 'notice' },
    ],
    actions: [
      {
        id: 'resetPassword',
        label: '@CM.SetPassword',
        type: 'submit',
        enabledWhen: '#state.rules.canReset',
      },
    ],
  },
};

/** The same localized, read-only identity is used by the reset form and its result messages. */
export function passwordRecoveryIdentityText(identity: unknown): UiPopupFormattedText | null {
  if (!identity || typeof identity !== 'object') return null;
  const { accountName, username, email } = identity as Record<string, unknown>;
  if (
    typeof accountName !== 'string' ||
    typeof username !== 'string' ||
    typeof email !== 'string' ||
    !accountName.trim() ||
    !username.trim() ||
    !email.trim()
  )
    return null;
  return {
    kind: 'formatted-text',
    parts: [
      { text: { EN: 'Account: ', EL: 'Λογαριασμός: ' }, style: 'plain' },
      { text: { EN: accountName, EL: accountName }, style: 'bold' },
      { text: { EN: ' · Username: ', EL: ' · Όνομα χρήστη: ' }, style: 'plain' },
      { text: { EN: username, EL: username }, style: 'bold' },
      { text: ' · Email: ', style: 'plain' },
      { text: { EN: email, EL: email }, style: 'italic' },
    ],
  };
}

/** Public recovery describes the supplied identity only, not a resolved account. */
export function passwordRecoveryRequestIdentityText(identity: string): UiPopupFormattedText {
  return {
    kind: 'formatted-text',
    parts: [
      {
        text: { EN: 'Submitted username or email: ', EL: 'Όνομα χρήστη ή email που υποβλήθηκε: ' },
        style: 'plain',
      },
      { text: { EN: identity, EL: identity }, style: identity.includes('@') ? 'italic' : 'bold' },
    ],
  };
}

export function createResetPasswordPopupDefinition(identity: unknown): UiPopupDefinition {
  const text = passwordRecoveryIdentityText(identity);
  const view = RESET_PASSWORD_POPUP.view;
  if (!text || !view) return RESET_PASSWORD_POPUP;
  return {
    ...RESET_PASSWORD_POPUP,
    view: {
      ...view,
      content: view.content.map((item) =>
        item.id === 'reset-password-section' && item.kind === 'section'
          ? {
              ...item,
              children: [
                { id: 'recovery-account', kind: 'note', icon: 'bi-person-circle', text },
                ...item.children,
              ],
            }
          : item,
      ),
    },
  };
}
