import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadEnvFile } from 'node:process';
import { fileURLToPath } from 'node:url';
import {
  readUiHostConfig,
  type UiHostConfig,
  type UiHostEnvironment,
} from '@manatos/shared-ui/node';

export type Ejs1NodeEnvironment = UiHostEnvironment;
export type Ejs1Config = UiHostConfig;

const uiRoot = fileURLToPath(new URL('../', import.meta.url));

export function readEjs1Config(environment: NodeJS.ProcessEnv): Ejs1Config {
  return readUiHostConfig(environment, 3003, uiRoot);
}

export function loadEjs1Config(): Ejs1Config {
  const envPath = resolve(uiRoot, '.env');
  if (existsSync(envPath)) loadEnvFile(envPath);
  return readEjs1Config(process.env);
}
