/** Shared shell presentation/event contracts, not owned by either context model. */
export interface UiMenuItem {
  id: string;
  label: string;
  icon: string;
  description: string;
  active?: boolean;
  checked?: boolean;
  separatorBefore?: boolean;
  children?: readonly UiMenuItem[];
}

/** Native language listeners also refresh localized navigation descriptions. A
 * language change alone is not a native authorization or navigation invalidation. */
export type ApplicationStateChange =
  'platform' | 'platformLock' | 'runtime' | 'navigation' | 'preferences' | 'language' | 'uiState';
