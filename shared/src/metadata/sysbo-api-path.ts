import { allManatOSEntityDeclarations } from './subsystems/object-catalogue.js';

/** Canonical UI-to-API resource names, derived from subsystem-owned Entity declarations. */

// Transport identity follows the canonical symbolic Entity name. Existing
// sysUsers -> SysUsers URLs retain their exact historical capitalization.
const pathByKey: Readonly<Record<string, string>> = Object.freeze(
  Object.fromEntries(
    Object.values(allManatOSEntityDeclarations).map((entity) => [
      entity.key,
      entity.name[0]!.toUpperCase() + entity.name.slice(1),
    ]),
  ),
);

/** Resolve one configured API resource name. */
export function apiPathFor(key: string): string {
  const apiPath = pathByKey[key];
  if (!apiPath) {
    throw new Error(`No API path is configured for SysBO '${key}'.`);
  }
  return apiPath;
}
