import { MANATOS_COMPANY as canonicalCompany } from './domain/company-platform.js';
import {
  allManatOSSubsystemMetadata,
  type ManatOSSubsystemKey,
} from './metadata/subsystems/registry.js';

/** EJS0 consumes the historical company selection through this entrypoint. */
export const MANATOS_COMPANY = {
  ...canonicalCompany,
  subsystems: canonicalCompany.subsystems.filter(
    ({ key }) => !allManatOSSubsystemMetadata[key as ManatOSSubsystemKey]?.modernOnly,
  ),
};

export * from './domain/entities.js';

export * from './metadata/bo/index.js';

export * from './metadata/ui/index.js';

export * from './errors/app-error.js';
export * from './security/rate-limit-policy.js';
export * from './security/rate-limiter.js';

export * from './policies/password-rules.js';

export * from './domain/company-platform.js';

export * from './context/manatos-context.js';

export * from './metadata/dynamic-value.js';

export * from './metadata/field-normalization.js';

export * from './expressions/index.js';

export * from './domain/system-country-catalog.js';

export * from './presentation/entry-representation.js';

export * from './policies/authorization.js';

export * from './policies/entry-field-policy.js';

export * from './policies/reactive-runtime-policy.js';
export * from './policies/entry-aggregate-policy.js';

export * from './context/context-tree-runtime.js';
export * from './context/ctx-eval-environment.js';
export * from './context/root-context.js';

export * from './metadata/subsystems/object-catalogue.js';
export * from './metadata/subsystems/enum-registry.js';
export * from './metadata/subsystems/registry.js';
export * from './metadata/subsystems/types.js';

export * from './http/api-diagnostics.js';

export * from './multilingual/index.js';

export * from './multilingual/metadata/index.js';

export * from './metadata/sysbo-api-path.js';

export {
  localizeLegacyStorageMetadata,
  localizeKnownStorageStatus,
} from './multilingual/metadata/settings-legacy.js';
