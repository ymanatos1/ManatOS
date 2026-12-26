import {
  deploymentValue,
  parseHttpOrigin,
  resolveApiBaseUrl,
  resolveListeningPort,
} from '@manatos/shared/node';
import { resolveDocumentationRepositoryRoot } from './documentation-source.js';

export type UiHostEnvironment = 'development' | 'test' | 'production';

export interface UiHostConfig {
  readonly nodeEnv: UiHostEnvironment;
  readonly uiEnvironment?: UiHostEnvironment;
  readonly uiPort: number;
  readonly apiBaseUrl: string;
  readonly authDelegationSecret: string;
  readonly internalApiKey?: string;
  readonly allowAdminEmailVerification?: boolean;
  readonly publicBaseUrl?: string;
  readonly documentationRepositoryRoot: string;
  /** Only ingress peers that sanitize forwarded headers may be trusted. */
  readonly trustedProxies?: readonly string[];
}

function environmentMode(value: string): UiHostEnvironment {
  if (value === 'development' || value === 'test' || value === 'production') return value;
  throw new Error('NODE_ENV and UI_ENVIRONMENT must be development, test or production.');
}

export function readUiHostConfig(
  environment: NodeJS.ProcessEnv,
  defaultPort: number,
  hostRoot: string,
): UiHostConfig {
  const uiPort = resolveListeningPort(environment, 'UI_PORT', defaultPort);
  const authDelegationSecret = environment.AUTH_DELEGATION_SECRET?.trim();
  if (!authDelegationSecret) throw new Error('AUTH_DELEGATION_SECRET is required.');
  const internalApiKey = environment.INTERNAL_API_KEY?.trim();
  const publicBaseUrl = deploymentValue(
    environment.UI_PUBLIC_BASE_URL ?? environment.PUBLIC_BASE_URL,
  );
  const proxies = deploymentValue(environment.UI_TRUST_PROXY) ?? 'loopback';

  return Object.freeze({
    nodeEnv: environmentMode(
      deploymentValue(environment.NODE_ENV) ??
        deploymentValue(environment.UI_ENVIRONMENT) ??
        'development',
    ),
    uiEnvironment: environmentMode(deploymentValue(environment.UI_ENVIRONMENT) ?? 'production'),
    uiPort,
    apiBaseUrl: resolveApiBaseUrl(environment.API_BASE_URL, uiPort),
    authDelegationSecret,
    allowAdminEmailVerification: (environment.ALLOW_ADMIN_EMAIL_VERIFICATION ?? 'true') === 'true',
    ...(internalApiKey ? { internalApiKey } : {}),
    ...(publicBaseUrl
      ? { publicBaseUrl: parseHttpOrigin('UI_PUBLIC_BASE_URL', publicBaseUrl) }
      : {}),
    documentationRepositoryRoot: resolveDocumentationRepositoryRoot(
      deploymentValue(environment.DOCUMENTATION_REPOSITORY_ROOT) ?? '..',
      hostRoot,
    ),
    trustedProxies: Object.freeze(
      proxies === 'false'
        ? []
        : proxies
            .split(',')
            .map((value) => value.trim())
            .filter(Boolean),
    ),
  });
}
