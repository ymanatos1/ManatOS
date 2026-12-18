import { defineConfig } from 'vitest/config';
import { vitestTimeouts } from '../shared/test/support/verification-timeouts.mjs';

export default defineConfig({
  test: {
    ...vitestTimeouts,
    environment: 'happy-dom',
    setupFiles: ['./test/setup.ts'],
  },
});
