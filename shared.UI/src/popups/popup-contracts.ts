/** Shared Popup presentation, credential privacy, and action contracts.
 * These types are not tied to either a legacy CTX or CTX2 owner.
 * The original Popup/Flow business rules remain in their existing runtimes.
 */
import type { UiSemanticLayoutNode } from '../runtime/component.js';
import type { UiPopupFieldDefinition } from './popup-definition.js';
import type {
  UiSurfaceInvocation,
  UiSurfaceOpenOptions,
  UiSurfaceResult,
} from '../runtime/surface/invocation.js';

/** The inspectable projection; a password never has a `value` property. */
export interface UiPopupSafeField {
  readonly value?: string;
  readonly valid: boolean;
  readonly present?: boolean;
  readonly length?: number;
  readonly lengthValid?: boolean;
  readonly hasAlpha?: boolean;
  readonly hasNumber?: boolean;
  readonly hasSymbol?: boolean;
  readonly matches?: boolean;
}

export type UiPopupSensitiveFacts = Omit<UiPopupSafeField, 'value'>;

/** Plain values for ordinary inputs, safe facts only for secrets. */
export type UiPopupSnapshotValue = string | UiPopupSensitiveFacts;

export type UiPopupFieldState = UiPopupFieldDefinition &
  UiPopupSafeField & {
    readonly originalValue?: string;
  };

/** Compatibility name for the canonical semantic layout-node contract. */
export type UiPopupLayoutNode = UiSemanticLayoutNode;

export interface UiPopupLevel {
  readonly control: {
    readonly host: 'popup';
    readonly kind: string;
    readonly instanceId: string;
    readonly invocation: UiSurfaceInvocation;
    readonly flow?: UiSurfaceOpenOptions['flow'];
    readonly result: UiSurfaceResult;
  };

  readonly state: {
    tab?: string;
    busy: boolean;
    notice: string | null;
    noticeTone?: 'info' | 'danger';
    rules: Record<string, boolean>;
    actions: Record<string, boolean>;
    visibleActions: Record<string, boolean>;
    visibleTabs: Record<string, boolean>;
    enabledTabs: Record<string, boolean>;
    requiredTabs: Record<string, boolean>;
    invalidatedTabs: Record<string, boolean>;
    expressionErrors: Record<string, string>;
    [resourceStatus: string]: unknown;
  };

  readonly layout: {
    readonly title: UiPopupLayoutNode;
    readonly tabs?: Readonly<Record<string, UiPopupLayoutNode>>;
    readonly content?: UiPopupLayoutNode;
    readonly actions?: UiPopupLayoutNode;
  };

  readonly data: {
    /** Read-only presentation/input projection supplied at invocation. */
    readonly content: Readonly<Record<string, unknown>>;

    /** Canonical field metadata and live state, as in EJS0 entry forms. */
    readonly fields: Record<string, UiPopupFieldState>;

    /** Immutable initial snapshots; sensitive fields contain safe facts only. */
    readonly original: Readonly<Record<string, UiPopupSnapshotValue>>;

    /** Synchronized inspection snapshots, NOT a second writable authority. */
    readonly current: Record<string, UiPopupSnapshotValue>;

    readonly resources: {
      readonly runtime: Record<string, unknown>;
    };
    /** Ordinary, inspectable selection. Never includes OAuth tokens. */
    readonly selection: { readonly externalProviderId: string | null };
  };
}

export interface UiPopupActionRequest {
  readonly popupId: string;
  readonly actionId: string;
  readonly activeTab: string;
}

export type UiPopupActionListener = (request: UiPopupActionRequest) => void;
