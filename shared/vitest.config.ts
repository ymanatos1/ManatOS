import { defineConfig } from 'vitest/config';
import { vitestTimeouts } from './test/support/verification-timeouts.mjs';

export default defineConfig({ test: { ...vitestTimeouts } });
