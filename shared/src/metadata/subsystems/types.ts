import type { MultilingualLiteral } from '../../multilingual/metadata/index.js';
import type { SysBOFieldMetadata } from '../bo/types.js';
/** Stable subsystem ownership domain. Platform-owned subsystems name their platform id. */
export type ManatOSSubsystemOwner =
  Readonly<{ kind: 'manatos' }> | Readonly<{ kind: 'platform'; platformId: string }>;

export interface ManatOSEnumValueMetadata {
  value: string | number;
  label?: string | MultilingualLiteral;
  /** Optional plural caption for collective presentations such as List SuperFilters. */
  pluralLabel?: string | MultilingualLiteral;
  icon?: string;
  tone?: 'primary' | 'secondary' | 'success' | 'danger' | 'warning' | 'info';
  toneStrength?: 'soft' | 'normal' | 'strong';
  readonly [property: string]: unknown;
}

/** Canonical enum definition contributed by exactly one subsystem. */
export interface ManatOSEnumMetadata {
  key: string;
  name: string;
  label: string;
  values: Readonly<Record<string, ManatOSEnumValueMetadata>>;
  /** Properties calculated uniformly for every enum value and evaluated on CTX projection/access. */
  calculatedProperties?: Readonly<Record<string, Readonly<{ expression: string }>>>;
}

/** Optional, one-to-one physical fields belonging to the same logical entity. */
export interface ManatOSEntityExtensionMetadata {
  readonly fieldDefinition: Readonly<Record<string, SysBOFieldMetadata>>;
  readonly storage?: Readonly<{ collection: string; optional: true }>;
}

/** Canonical subsystem definition. Entity membership is derived from BO metadata. */
export interface ManatOSSubsystemMetadata {
  key: string;
  name: string;
  label: string;
  description: string;
  owner: ManatOSSubsystemOwner;
  /** Exclude this subsystem from the historical Shared entrypoint's company selection. */
  modernOnly?: true;
  /** Canonical enums contributed by this subsystem. */
  enums?: Readonly<Record<string, ManatOSEnumMetadata>>;
  /** New symbolic members of an enum supplied by another selected subsystem. */
  enumValueAdditions?: Readonly<Record<string, Readonly<Record<string, ManatOSEnumValueMetadata>>>>;
  /** Overrides of symbolic members of an existing enum, selected with this subsystem. */
  enumValueOverrides?: Readonly<
    Record<string, Readonly<Record<string, Partial<ManatOSEnumValueMetadata>>>>
  >;
  /** Additive fields on canonical entities, owned by this selected subsystem. */
  entityExtensions?: Readonly<Record<string, ManatOSEntityExtensionMetadata>>;
}
