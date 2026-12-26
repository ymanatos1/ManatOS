import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadEnvFile } from 'node:process';
import { fileURLToPath } from 'node:url';
import {
  readUiHostConfig,
  type UiHostConfig,
  type UiHostEnvironment,
} from '@manatos/shared-ui/node';

export type Ng1HostEnvironment = UiHostEnvironment;

export interface Ng1HostConfig extends UiHostConfig {
  readonly angularDistRoot: string;
}

export const ng1HostRoot = fileURLToPath(new URL('../../', import.meta.url));

export function readNg1HostConfig(environment: NodeJS.ProcessEnv): Ng1HostConfig {
  return Object.freeze({
    ...readUiHostConfig(environment, 3002, ng1HostRoot),
    angularDistRoot: resolve(
      ng1HostRoot,
      environment.ANGULAR_DIST_ROOT?.trim() || 'dist/ui.NG1/browser',
    ),
  });
}

export function loadNg1HostConfig(): Ng1HostConfig {
  const envPath = resolve(ng1HostRoot, '.env');
  if (existsSync(envPath)) loadEnvFile(envPath);
  return readNg1HostConfig(process.env);
}
