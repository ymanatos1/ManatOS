import { defineConfig } from 'vitest/config';
import {
  vitestProjectTimeouts,
  vitestTimeouts,
} from '../shared/test/support/verification-timeouts.mjs';

// The runtime configuration test now exercises the Node host resolver.
const hostTests = ['test/host/**/*.test.ts', 'test/runtime-config.test.ts'];

export default defineConfig({
  test: {
    ...vitestTimeouts,
    /**
     * Keep browser/component tests and Node-host tests in independent
     * Vitest projects. This replaces the deprecated per-file environment configuration.
     *
     * Browser tests need happy-dom and Angular's TestBed initialization.
     * Server-host tests need a real Node environment and must not initialize
     * the Angular DOM testing environment.
     *
     * The include/exclude patterns are deliberately disjoint: each test
     * runs once, and new tests under test/host/ stay in the Node project.
     */
    projects: [
      {
        test: {
          ...vitestProjectTimeouts,
          name: 'browser',
          environment: 'happy-dom',
          include: ['test/**/*.test.ts'],
          exclude: hostTests,
          setupFiles: ['./test/setup.ts'],
        },
      },
      {
        test: {
          ...vitestProjectTimeouts,
          name: 'node-host',
          environment: 'node',
          include: hostTests,
        },
      },
    ],
  },
});
