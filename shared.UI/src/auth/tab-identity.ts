export const AUTH_TAB_HEADER = 'x-manatos-auth-tab';
export const AUTH_TAB_QUERY = 'authTab';
export const AUTH_TAB_STORAGE_KEY = 'manatos.auth.tab.v1';

export function isAuthTabId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value)
  );
}
