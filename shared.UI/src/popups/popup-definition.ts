/**
 * Framework-independent semantic definitions for ManatOS functional popups.
 *
 * These describe WHAT a popup contains. Angular, EJS and other UI
 * adapters decide HOW to render the declared components.
 *
 * A popup owns exactly one #level. Multiple views may opt into tab selection;
 * single-view popups carry no mutable tab-selection state.
 * Component IDs are stable within that popup and are reused by #layout.
 */

import {
  resolveMetadataText,
  type MetadataLanguage,
  type UiPageIdentity,
  type MultilingualLiteral,
} from '@manatos/shared/modern';

import type { UiSurfaceRecoveryPolicy } from '../runtime/surface/recovery.js';

/** User-visible popup text, resolved only by presentation consumers. */
export type UiPopupText = string | MultilingualLiteral;

/** Read-only inline text with semantic emphasis, never executable markup. */
export interface UiPopupFormattedText {
  readonly kind: 'formatted-text';
  readonly parts: readonly {
    readonly text: UiPopupText;
    readonly style: 'plain' | 'bold' | 'italic';
  }[];
}

export function isPopupFormattedText(value: unknown): value is UiPopupFormattedText {
  if (
    !value ||
    typeof value !== 'object' ||
    !('kind' in value) ||
    value.kind !== 'formatted-text' ||
    !('parts' in value) ||
    !Array.isArray(value.parts)
  )
    return false;
  return value.parts.every((part: unknown) => {
    if (!part || typeof part !== 'object' || !('style' in part) || !('text' in part)) return false;
    return (
      (part.style === 'plain' || part.style === 'bold' || part.style === 'italic') &&
      (typeof part.text === 'string' ||
        (!!part.text &&
          typeof part.text === 'object' &&
          'EN' in part.text &&
          typeof part.text.EN === 'string' &&
          (!('EL' in part.text) || typeof part.text.EL === 'string')))
    );
  });
}

export function resolvePopupTextParts(
  value: UiPopupText | UiPopupFormattedText,
  language: MetadataLanguage,
) {
  const parts = isPopupFormattedText(value)
    ? value.parts
    : [{ text: value, style: 'plain' as const }];
  return parts.map((part) => ({
    text: resolveMetadataText(part.text, language),
    plain: part.style === 'plain',
    bold: part.style === 'bold',
    italic: part.style === 'italic',
  }));
}

/** Resolve localized message data while preserving ordinary structured parameters. */
export function resolvePopupMessageValue(value: unknown, language: MetadataLanguage): unknown {
  if (isPopupFormattedText(value)) return resolvePopupTextParts(value, language);
  if (typeof value === 'string') return resolveMetadataText(value, language);
  if (
    value &&
    typeof value === 'object' &&
    typeof (value as Record<string, unknown>)['EN'] === 'string'
  )
    return resolveMetadataText(value as MultilingualLiteral, language);
  return value;
}

/** Common page context for ordinary and semantically formatted message bodies. */
export function resolvePopupMessageContent(
  params: Readonly<Record<string, unknown>>,
  language: MetadataLanguage,
) {
  const body = params['text'] ?? params['message'] ?? '';
  const values = Object.fromEntries(
    Object.entries(params).map(([key, value]) => [key, resolvePopupMessageValue(value, language)]),
  );
  const resolved = values['text'] ?? values['message'] ?? '';
  const text = typeof resolved === 'string' ? resolved : '';
  const textParts = isPopupFormattedText(body) ? resolvePopupTextParts(body, language) : [];
  const identity = params['accountIdentity'];
  const plainText = [
    text || textParts.map((part) => part.text).join(''),
    isPopupFormattedText(identity)
      ? resolvePopupTextParts(identity, language)
          .map((part) => part.text)
          .join('')
      : '',
  ]
    .filter(Boolean)
    .join('\n');
  return { ...values, text, textParts, plainText };
}

export type UiPopupId =
  | 'auth.signin'
  | 'auth.register'
  | 'auth.resetPassword'
  | 'auth.changePassword'
  | 'message.alert'
  | 'message.error'
  | 'semantic.changeReport'
  | 'semantic.unsavedChanges'
  | (string & {});

export type UiPopupCredentialMode = 'signin' | 'register' | 'recovery' | 'reset' | 'change';
export type UiPopupProviderPurpose = 'signin' | 'register';

/** Anonymous-safe provider data returned by the public API. */
export interface UiPublicExternalAuthProvider {
  readonly provider: string;
  readonly label: string;
  readonly icon: string;
  readonly registered: boolean;
  readonly enabled: boolean;
  readonly configured: boolean;
  readonly hostAvailable?: boolean;
}

export interface UiPopupTitleDefinition {
  readonly title: UiPopupText;
  readonly subtitle: UiPopupText;
  readonly icon: string;
}

export interface UiPopupFieldDefinition {
  readonly id: string;
  readonly label: UiPopupText;
  readonly type: 'text' | 'email' | 'password';
  readonly autocomplete: string;
  readonly required: boolean;
  readonly minLength?: number;
  /** Non-secret prefilled input, preserved in the original Popup owner. */
  readonly initialValue?: string;
  readonly readOnly?: boolean;
  readonly disabled?: boolean;

  /**
   * Password requirements are popup-definition policy, not
   * independently authored Angular validation rules.
   */
  readonly requiresAlpha?: boolean;
  readonly requiresNumber?: boolean;
  readonly requiresSymbol?: boolean;

  /**
   * Sensitive fields never expose their actual value through CTX.
   * Angular keeps the raw password only in its protected form input.
   */
  readonly sensitive?: boolean;
}

export interface UiPopupIntroDefinition {
  readonly id: string;
  readonly kind: 'intro';
  readonly reSignInWelcome?: boolean;
  readonly page: UiPageIdentity;
}

export interface UiPopupSectionDefinition {
  readonly id: string;
  readonly kind: 'section';
  readonly icon: string;
  readonly heading: UiPopupText;
  readonly description?: UiPopupText;
  readonly children: readonly UiPopupContentDefinition[];
}

export interface UiPopupProvidersDefinition {
  readonly id: string;
  readonly kind: 'external-providers';
  readonly purpose: UiPopupProviderPurpose;
  /** During ReSignIn only this provider is enabled; all buttons remain visible. */
  readonly enabledProvider?: string;
}

export interface UiPopupCredentialsDefinition {
  readonly id: string;
  readonly kind: 'auth-credentials';
  readonly mode: UiPopupCredentialMode;
  readonly fieldIds: readonly string[];
  /** Optional navigation action owned by the credential component. */
  readonly recoveryActionId?: string;
  readonly recoveryDisabled?: boolean;
}

export interface UiPopupEmailMethodDefinition {
  readonly id: string;
  readonly kind: 'email-method';
  readonly label: UiPopupText;
  readonly description: UiPopupText;
  readonly actionId: string;
}

export interface UiPopupNoticeDefinition {
  readonly id: string;
  readonly kind: 'notice';
}

export interface UiPopupNoteDefinition {
  readonly id: string;
  readonly kind: 'note';
  readonly icon: string;
  readonly text: UiPopupText | UiPopupFormattedText;
  readonly illustration?: string;
}

export type UiPopupContentDefinition =
  | UiPopupIntroDefinition
  | UiPopupSectionDefinition
  | UiPopupProvidersDefinition
  | UiPopupCredentialsDefinition
  | UiPopupEmailMethodDefinition
  | UiPopupNoticeDefinition
  | UiPopupNoteDefinition
  | UiPopupFeatureContentDefinition;

/** A feature-owned embedded body; the popup framework does not know its domain. */
export interface UiPopupFeatureContentDefinition {
  readonly id: string;
  readonly kind: 'feature-content';
  /** An embedded feature owns its semantic child declarations explicitly. */
  readonly children?: readonly UiPopupFeatureContentDefinition[];
  /** Optional conditional child composition, driven by a declared ordinary CTX field. */
  readonly variantField?: string;
  readonly variants?: Readonly<Record<string, readonly UiPopupFeatureContentDefinition[]>>;
}

export interface UiPopupActionDefinition {
  readonly id: string;
  readonly label: UiPopupText;
  readonly icon?: string;
  readonly type: 'button' | 'submit';
  readonly alignment?: 'start' | 'end';
  /** Presentation only: non-submit actions may be visually primary. */
  readonly primary?: boolean;
  /** Generic semantic intent. Adapters may style danger actions accordingly. */
  readonly tone?: 'danger' | 'normal';
  /** Dismiss locally after a valid action only if no Flow/caller event owns it. */
  readonly dismissIfUnmapped?: boolean;
  /** Switch the active hidden tab without creating another popup or CTX level. */
  readonly targetTab?: string;

  /**
   * Existing ManatOS expression syntax.
   * Evaluated relative to this popup's own #level.
   *
   * No expression means the action is enabled.
   */
  readonly enabledWhen?: string;
  readonly visibleWhen?: string;
}

export interface UiPopupTabDefinition {
  readonly id: string;
  readonly title: UiPopupTitleDefinition;
  readonly content: readonly UiPopupContentDefinition[];
  readonly actions: readonly UiPopupActionDefinition[];
  /** Optional reactive tab conditions. Absent conditions preserve existing Auth behavior. */
  readonly visibleWhen?: string;
  readonly enabledWhen?: string;
  /** Step completion policy, independent from visibility and navigation. */
  readonly requiredWhen?: string;
  /** Ordinary popup field IDs whose changes invalidate this tab's completion evidence. */
  readonly invalidateOn?: readonly string[];
}

export interface UiPopupRuleDefinition {
  readonly id: string;
  readonly expression: string;
}

/** Optional control navigation, including controls embedded in content (not just footer). */
export interface UiPopupNavigationDefinition {
  readonly from: string;
  readonly to: string;
  readonly actionId: string;
}

/** Optional renderer capability, not an Auth/Message check in generic hosts. */
export interface UiPopupPresentation {
  readonly content?: 'standard' | 'message' | 'change-report' | (string & {});
  /** Expose an accessible tab strip; Auth's hidden tabs stay hidden by default. */
  readonly tabNavigation?: 'visible';
  /** CSS-only appearance; never used for action/CTX workflow policy. */
  readonly variant?:
    'register' | 'reset' | 'change' | 'message' | 'error' | 'report' | 'unsaved' | 'storage';
}

export interface UiPopupDefinition {
  readonly id: UiPopupId;
  /** Absent classification fails closed during outage capture. */
  readonly recovery?: Exclude<UiSurfaceRecoveryPolicy, 'unclassified'>;
  readonly presentation?: UiPopupPresentation;
  /** PopupTabs is an opt-in capability. A standalone popup declares only view. */
  readonly initialTab?: string;
  readonly view?: UiPopupTabDefinition;
  /** Absent means no cross-tab navigation capability is required. */
  readonly navigation?: readonly UiPopupNavigationDefinition[];
  /** Optional single popup-wide footer; absent preserves Auth per-tab actions. */
  readonly actions?: readonly UiPopupActionDefinition[];

  readonly showLanguageSelection: boolean;
  readonly allowFontScale: boolean;
  readonly allowDebugger: boolean;

  readonly fields: readonly UiPopupFieldDefinition[];
  readonly rules: readonly UiPopupRuleDefinition[];
  readonly tabs?: readonly UiPopupTabDefinition[];
}

/** Normalize presentation views without introducing a mandatory Tabs capability.
 * Exactly one of `view` or `tabs` must be declared.
 * Tab navigation is available only when `tabs` has two or more entries.
 */
export function popupViews(definition: UiPopupDefinition): readonly UiPopupTabDefinition[] {
  if (definition.view && definition.tabs)
    throw new Error('Popup cannot declare both view and tabs.');
  const views = definition.view ? [definition.view] : (definition.tabs ?? []);
  if (!views.length) throw new Error('Popup must declare a view or tabs.');
  if (definition.tabs && definition.tabs.length < 2)
    throw new Error('PopupTabs requires at least two views; use view instead.');
  return views;
}
