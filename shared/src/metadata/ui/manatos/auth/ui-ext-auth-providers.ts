import type { SysBOUIMetadata } from '../../types.js';
import {
  standardAddAction,
  standardEntryActions,
  standardQuickViewAction,
  systemFieldOverrides,
  systemTab,
  tab,
} from '../../common.js';

export const sysBOExtAuthProvidersUIMetadata: SysBOUIMetadata = {
  key: 'sys-ext-auth-providers',
  superFilters: ['provider'],

  // ---------------------------------------------------------------------------
  // UI VIEWS — full editor plus the standard declarative read-only Quick View.
  // `main` contributes no record override, so it uses the common record below.
  // ---------------------------------------------------------------------------
  defaultUIView: 'main',
  uiViews: {
    main: {
      viewType: 'full',
      label: '@EN.manatos.auth.extAuthProviders.label.Standard' /* Standard */,
    },
    quickView: {
      viewType: 'quick',
      label: '@EN.common.label.QuickView' /* Quick view */,
      record: {
        readOnly: true,
        tabs: [
          tab('general', '@CM.AccountGeneral', 10, {
            icon: 'info-circle',
            layout: 'details',
            representation: 'summary',
            content: [
              {
                kind: 'column',
                content: [
                  { kind: 'field', field: 'provider' },
                  { kind: 'field', field: 'enabled' },
                  { kind: 'field', field: 'callbackPath' },
                  { kind: 'field', field: 'tenant' },
                ],
              },
            ],
          }),
          tab('credentials', 'Credentials', 20, {
            icon: 'key-fill',
            layout: 'details',
            representation: 'summary',
            content: [
              {
                kind: 'column',
                content: [
                  { kind: 'field', field: 'hasClientSecret' },
                  { kind: 'field', field: 'secretUpdatedAt' },
                  { kind: 'field', field: 'credentialsVerified' },
                  { kind: 'field', field: 'credentialsVerifiedAt' },
                ],
              },
            ],
          }),
          systemTab(),
        ],
      },
    },
  },

  // ---------------------------------------------------------------------------
  // COMMON ENTITY UI — shared by all present/future uiViews unless overridden.
  // ---------------------------------------------------------------------------
  list: {
    common: {
      visibleFields: ['provider', 'enabled', 'callbackPath', 'credentialsVerified'],
      filterFields: ['provider'],
      sortableFields: ['provider', 'enabled', 'callbackPath', 'credentialsVerified'],
      addAction: {
        ...standardAddAction('Add provider'),
        enabled: { expression: '#control.facts.addConstraintReached !== true' },
        disableWhenAllEnumValuesExistForField: 'provider',
        disabledReason:
          '@EN.ExternalAuthProviders.AllConfigured' /* All supported external authentication providers are already configured. */,
      },
      rowActions: {
        quickView: standardQuickViewAction('sys-ext-auth-providers'),
      },
      notice: {
        tone: 'info',
        icon: 'info-circle-fill',
        title:
          '@EN.manatos.auth.extAuthProviders.title.OneConfigurationRecordPerProvider' /* One configuration record per provider. */,
        text: '@EN.ExternalAuthProviders.UniqueConfiguration' /* Each supported external authentication provider can have at most one configuration record. Existing provider records must be edited rather than added again. */,
      },
    },
    views: {
      main: { label: '@EN.manatos.auth.extAuthProviders.label.Standard' /* Standard */ },

      simple: {
        label: '@EN.manatos.auth.extAuthProviders.label.Simple' /* Simple */,
        visibleFields: ['provider', 'enabled'],
      },
    },
  },
  record: {
    // Entry tabs / layout
    tabs: [
      tab('general', '@CM.AccountGeneral', 10, {
        icon: 'info-circle',
        layout: 'form',
        content: [
          { kind: 'field', field: 'provider' },
          { kind: 'field', field: 'enabled' },
          // Callback path always owns a full row. Provider-specific Tenant, when
          // visible, begins on the following row; visibility remains declarative
          // while layout does not transiently resize after CTX policy evaluation.
          { kind: 'field', field: 'callbackPath', span: 12 },
          { kind: 'field', field: 'tenant', span: 6 },
          {
            kind: 'component',
            span: 12,
            component: {
              key: 'contextual-help',
              readOnly: true,
              bindings: { selectedKey: { expression: 'provider' } },
              options: {
                itemsDataKey: 'providerDefinitions',
                itemKey: 'provider',
                contentKey: 'generalHelp',
                collapsible: true,
                initiallyCollapsed: true,
              },
            },
          },
        ],
      }),
      tab('secrets', 'Secrets', 20, {
        icon: 'key-fill',
        layout: 'form',
        content: [
          {
            kind: 'component',
            span: 12,
            component: {
              key: 'provider-credentials',
              readOnly: false,
              composition: [
                {
                  kind: 'component',
                  span: 12,
                  component: {
                    key: 'information-panel',
                    readOnly: true,
                    bindings: {
                      state: {
                        expression:
                          "mode === 'create' ? null : credentialsVerified === true ? 'verified' : " +
                          "clientId != null && clientId !== '' && hasClientSecret === true ? 'stored' : 'empty'",
                      },
                    },
                    options: {
                      label: 'Credential status',
                      states: {
                        verified: {
                          tone: 'success',
                          icon: 'check-circle-fill',
                          title: 'Credentials verified',
                          text: [
                            'Client ID and Client secret are stored and were successfully tested',
                            {
                              field: 'credentialsVerifiedAt',
                              format: 'datetime-elapsed',
                              prefix: ' on ',
                            },
                            '. The plaintext secret is intentionally never returned to the UI.',
                          ],
                        },
                        stored: {
                          tone: 'warning',
                          icon: 'exclamation-triangle-fill',
                          title: 'Credentials stored, not verified',
                          text: 'The stored Client ID and Client secret have not been successfully verified.',
                        },
                        empty: {
                          tone: 'info',
                          icon: 'info-circle-fill',
                          title: 'No credentials stored',
                          text: 'No Client ID and Client secret pair is stored. Credentials must be configured and verified before this provider can be used.',
                        },
                      },
                    },
                  },
                },
                // EJS0 parity: both inputs belong to the same transient Entry
                // workflow. Neither the Client ID draft nor the secret is a
                // generic CTX Field write before canonical Entry Save.
                {
                  kind: 'component',
                  span: 6,
                  component: {
                    key: 'workflow-input',
                    options: {
                      name: 'clientId',
                      label: 'Client ID',
                      type: 'text',
                      maxLength: 500,
                      autocomplete: 'off',
                    },
                  },
                },
                {
                  kind: 'component',
                  span: 6,
                  component: {
                    key: 'workflow-input',
                    options: {
                      name: 'clientSecret',
                      label: 'Client secret',
                      type: 'password',
                      maxLength: 2000,
                      autocomplete: 'new-password',
                      helpText:
                        'Client ID and Client secret are one pending pair. Verification tests the screen values; only Save persists them.',
                    },
                  },
                },
                {
                  kind: 'inline',
                  content: [
                    { kind: 'action', action: 'changeCredentials' },
                    { kind: 'action', action: 'verifyCredentials' },
                    { kind: 'action', action: 'removeCredentials' },
                    { kind: 'field', field: 'credentialsVerified', representation: 'badge' },
                  ],
                },
              ],
              // One declarative action row; host flows own transient credential work.
              actions: {
                changeCredentials: {
                  kind: 'flow',
                  visible: true,
                  enabled: {
                    expression:
                      "mode === 'create' ? permissions.create === true : " +
                      "mode === 'edit' && permissions.update === true",
                  },
                  icon: 'pencil-square',
                  tone: 'primary',
                  emphasis: 'outline',
                  label: 'Change credentials',
                  flow: 'auth.credentials.change',
                },
                verifyCredentials: {
                  kind: 'flow',
                  visible: true,
                  enabled: {
                    expression:
                      "mode === 'create' ? permissions.create === true : " +
                      "mode === 'edit' && permissions.update === true",
                  },
                  icon: 'check2-circle',
                  tone: 'success',
                  emphasis: 'outline',
                  label: 'Verify credentials',
                  flow: 'auth.credentials.verify',
                },
                removeCredentials: {
                  kind: 'flow',
                  visible: true,
                  enabled: {
                    expression: "mode === 'edit' && permissions.update === true",
                  },
                  icon: 'key',
                  tone: 'danger',
                  emphasis: 'outline',
                  label: 'Remove credentials',
                  flow: 'auth.credentials.remove',
                },
              },
            },
          },
          {
            kind: 'component',
            span: 12,
            component: {
              key: 'contextual-help',
              readOnly: true,
              bindings: { selectedKey: { expression: 'provider' } },
              options: {
                itemsDataKey: 'providerDefinitions',
                itemKey: 'provider',
                contentKey: 'secretsHelp',
                collapsible: true,
                initiallyCollapsed: true,
              },
            },
          },
        ],
      }),
      systemTab(),
    ],

    // Field presentation / policy overrides
    fieldOverrides: {
      ...systemFieldOverrides,

      /*
       * Provider identity is selectable only while creating a configuration.
       * Existing records are one-per-provider and therefore keep that identity
       * immutable in this administration UI.
       */
      provider: {
        editable: { expression: "mode === 'create'" },
        helpText: 'Exactly one configuration record is allowed for each supported provider.',
      },

      // Callback path is provider/application managed canonically; Tenant is
      // currently fixed by provider definitions and is presentation-readonly.
      tenant: {
        visible: {
          expression: "provider === 'microsoft'",
        },
        editable: false,
        helpText:
          'Provider-defined tenant value. Hidden when the selected provider does not define a tenant.',
      },

      /*
       * Client ID participates in the trusted Client ID + Client secret pair.
       * Do not allow the generic field editor to mutate it independently.
       */
      clientId: { editable: false },
      callbackPath: {
        helpText:
          'Provider-defined callback path. ManatOS combines it with PUBLIC_BASE_URL; administrators cannot override it.',
      },
      hasClientSecret: {
        label: '@EN.manatos.auth.extAuthProviders.label.ClientSecret' /* Client secret */,
        presentation: {
          mode: 'summary',
          icon: { expression: "hasClientSecret ? 'lock-fill' : 'lock'" },
          tone: { expression: "hasClientSecret ? 'success' : 'secondary'" },
        },
      },
      credentialsVerified: {
        presentation: {
          mode: 'summary',
          icon: {
            expression: "credentialsVerified ? 'check-circle-fill' : 'x-circle'",
          },
          tone: {
            expression: "credentialsVerified ? 'success' : 'secondary'",
          },
        },
      },

      secretUpdatedAt: {
        presentation: { mode: 'summary', format: 'datetime-elapsed', emptyText: '—' },
      },
      credentialsVerifiedAt: {
        presentation: { mode: 'summary', format: 'datetime-elapsed', emptyText: '—' },
      },
    },

    // Entry commands
    entryActions: standardEntryActions,
  },
};
