import { describe, expect, it } from 'vitest';
import { allManatOSEntityDeclarations, apiPathFor } from '../src/modern.js';

const historicalResources: Readonly<Record<string, string>> = {
  'sys-users': 'SysUsers',
  'sys-principals': 'SysPrincipals',
  'sys-email-addresses': 'SysEmailAddresses',
  'sys-principal-email-addresses': 'SysPrincipalEmailAddresses',
  'sys-telephone-numbers': 'SysTelephoneNumbers',
  'sys-principal-telephone-numbers': 'SysPrincipalTelephoneNumbers',
  'sys-addresses': 'SysAddresses',
  'sys-principal-addresses': 'SysPrincipalAddresses',
  'sys-applications': 'SysApplications',
  'sys-guards': 'SysGuards',
  'sys-projects': 'SysProjects',
  'sys-posts': 'SysPosts',
  'sys-licenses': 'SysLicenses',
  'sys-ext-auth-providers': 'SysExtAuthProviders',
};

describe('canonical Entity resource discovery', () => {
  it('preserves every existing public resource name, including auxiliary Entities', () => {
    for (const [key, name] of Object.entries(historicalResources)) {
      expect(apiPathFor(key), key).toBe(name);
    }
  });

  it('derives resource names from declarations without a second path registry', () => {
    for (const declaration of Object.values(allManatOSEntityDeclarations)) {
      const expected = declaration.name[0]!.toUpperCase() + declaration.name.slice(1);
      expect(apiPathFor(declaration.key)).toBe(expected);
    }
    expect(() => apiPathFor('external-identities')).toThrow();
    expect(() => apiPathFor('sys-does-not-exist')).toThrow();
  });
});
