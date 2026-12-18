/** Reusable Surface action definitions. Hosts decide how navigation or dismissal occurs. */
export interface UiSurfaceActionDefinition {
  readonly id: 'close' | 'cancel' | 'save' | 'save-close' | 'select' | 'clear';
  readonly label: Readonly<{ EN: string; EL: string }>;
  readonly icon: string;
  readonly primary?: boolean;
  readonly implemented: boolean;
}

const ENTRY_SAVE: readonly UiSurfaceActionDefinition[] = [
  {
    id: 'save',
    label: { EN: 'Save and Stay', EL: 'Αποθήκευση και παραμονή' },
    icon: 'bi-check-circle',
    implemented: true,
  },
  {
    id: 'save-close',
    label: { EN: 'Save', EL: 'Αποθήκευση' },
    icon: 'bi-check-circle',
    primary: true,
    implemented: true,
  },
];

export function uiSurfaceActions(
  kind: 'entry' | 'list',
  host: 'page' | 'popup',
  allowClear = false,
): readonly UiSurfaceActionDefinition[] {
  if (kind === 'list' && host === 'page') return [];
  const exit: UiSurfaceActionDefinition =
    host === 'page'
      ? { id: 'close', label: { EN: 'Close', EL: 'Κλείσιμο' }, icon: 'bi-x-lg', implemented: true }
      : {
          id: 'cancel',
          label: { EN: 'Cancel', EL: 'Άκυρον' },
          icon: 'bi-x-lg',
          implemented: host === 'popup',
        };
  if (kind === 'entry') return [exit, ...ENTRY_SAVE];
  const clear: UiSurfaceActionDefinition = {
    id: 'clear',
    label: { EN: 'Clear', EL: 'Κενό' },
    icon: 'bi-x-circle',
    implemented: true,
  };
  return [
    exit,
    ...(allowClear ? [clear] : []),
    {
      id: 'select',
      label: { EN: 'Select', EL: 'Επιλογή' },
      icon: 'bi-check2',
      primary: true,
      implemented: true,
    },
  ];
}
