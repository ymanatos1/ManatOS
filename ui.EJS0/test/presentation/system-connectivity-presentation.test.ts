import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';

import { describe, expect, it, vi } from 'vitest';

const testDirectory = dirname(fileURLToPath(import.meta.url));
const source = (path: string) => readFile(resolve(testDirectory, '..', '..', path), 'utf8');

describe('system connectivity watchdog', () => {
  it('fails over locally after three transport failures and stops background polling', async () => {
    const watchdog = await source('public/js/shell/system-connectivity.js');
    const bootstrap = await source('public/js/runtime/bootstrap-runtime.js');
    const traffic = await source('public/js/debugger/api-traffic.js');
    const shell = await source('views/layout/shell.ejs');

    expect(watchdog).toContain('const FAILURE_THRESHOLD = 3');
    expect(watchdog).toContain('ManatOS system unavailable');
    expect(watchdog).toContain('automatic polling has been stopped');
    expect(watchdog).toContain('data-system-retry');
    expect(watchdog).toContain("fetch('/runtime/health'");
    expect(watchdog).toContain('workspaceRecovery?.markUnavailableAndDispose?.()');
    expect(watchdog).toContain("await fetch('/auth/logout'");
    expect(watchdog).toContain("location.assign('/?auth=signin')");
    expect(watchdog).not.toContain('data-system-sign-in');
    expect(watchdog).not.toContain('signInAndRecover');
    expect(watchdog).toContain('manatos:system-unavailable');
    expect(watchdog).toContain('dismissTransientUi();');
    expect(watchdog).toContain('manatos:dismiss-transient-ui');
    expect(watchdog).toContain('manatos:ui-physical-correlation-invalidated');
    expect(watchdog).toContain('[data-manatos-transient-ui]');
    expect(watchdog).toContain('document.querySelectorAll(\'[data-bs-toggle="dropdown"]\')');
    expect(watchdog).toContain('bootstrapApi.Dropdown.getInstance(toggle)?.hide()');
    expect(shell).not.toContain('/js/runtime/workspace-recovery.js');
    expect(shell.indexOf('/dist/manatos-runtime.js')).toBeLessThan(
      shell.indexOf('/js/shell/system-connectivity.js'),
    );
    expect(shell.indexOf('/js/shell/system-connectivity.js')).toBeLessThan(
      shell.indexOf('/js/runtime/bootstrap-runtime.js'),
    );

    expect(bootstrap).toContain("reportFailure?.('ui-bootstrap')");
    expect(bootstrap).toContain("reportSuccess?.('ui-bootstrap')");
    expect(bootstrap).toContain("reportFailure?.('ui-health')");
    expect(bootstrap).toContain("reportSuccess?.('ui-health')");
    expect(bootstrap).toContain("fetch('/runtime/health'");
    expect(bootstrap).toContain("window.addEventListener('manatos:system-unavailable'");

    expect(traffic).toContain("reportFailure?.('api-traffic')");
    expect(traffic).toContain("reportSuccess?.('api-traffic')");
    expect(traffic).toContain("window.addEventListener('manatos:system-unavailable'");
    expect(traffic).toContain('window.clearInterval(pollTimer)');
    expect(traffic).toContain('state.pollInFlight');
    expect(traffic).toContain('window.ManatOS?.connectivity?.unavailable === true');
    expect(traffic).toContain('state.pollInFlight = true');
    expect(traffic).toContain('state.pollInFlight = false');
  });

  it('distinguishes transport responses from explicit API unavailability and requires API recovery', async () => {
    const bootstrap = await source('public/js/runtime/bootstrap-runtime.js');
    const traffic = await source('public/js/debugger/api-traffic.js');

    const bootstrapFetch = bootstrap.indexOf('const fetchBootstrap = async () =>');
    const bootstrapSuccess = bootstrap.indexOf("reportSuccess?.('ui-bootstrap')", bootstrapFetch);
    const bootstrapErrorCheck = bootstrap.indexOf('if (!response.ok)', bootstrapFetch);
    expect(bootstrapFetch).toBeGreaterThan(-1);
    expect(bootstrapSuccess).toBeGreaterThan(bootstrapFetch);
    expect(bootstrapSuccess).toBeLessThan(bootstrapErrorCheck);
    const healthSuccess = bootstrap.indexOf("reportSuccess?.('ui-health')");
    const healthErrorCheck = bootstrap.indexOf('if (!response.ok)', healthSuccess);
    expect(healthSuccess).toBeGreaterThan(-1);
    expect(healthSuccess).toBeLessThan(healthErrorCheck);
    const trafficSuccess = traffic.indexOf("reportSuccess?.('api-traffic')");
    const trafficErrorCheck = traffic.indexOf('if (!response.ok)', trafficSuccess);
    expect(trafficSuccess).toBeGreaterThan(-1);
    expect(trafficErrorCheck).toBeGreaterThan(trafficSuccess);
    expect(bootstrap).toContain("reportFailure?.('api-health')");
    expect(bootstrap).toContain("reportSuccess?.('api-health')");

    // Exercise the real watchdog with a minimal browser host. The UI server
    // remains reachable throughout the simulated API outage.
    const watchdog = await source('public/js/shell/system-connectivity.js');
    const capture = vi.fn(async () => true);
    const assign = vi.fn();
    let apiAlive = false;
    const fetch = vi.fn(async () => ({ ok: true, json: async () => ({ alive: apiAlive }) }));
    const connectivity = runInNewContext(`${watchdog}\nwindow.ManatOS.connectivity`, {
      window: {
        ManatOS: { workspaceRecovery: { markUnavailableAndDispose: capture } },
        dispatchEvent: vi.fn(),
      },
      document: {
        addEventListener: vi.fn(),
        querySelector: () => null,
        querySelectorAll: () => [],
        documentElement: { dataset: {} },
      },
      CustomEvent,
      HTMLElement: class {},
      HTMLButtonElement: class {},
      fetch,
      location: { assign },
    }) as {
      reportFailure(source: string): void;
      reportSuccess(source: string): void;
      readonly unavailable: boolean;
      requestRetry(): Promise<boolean>;
    };

    connectivity.reportFailure('api-health');
    connectivity.reportSuccess('api-health');
    for (let attempt = 0; attempt < 2; attempt++) {
      connectivity.reportFailure('api-health');
      connectivity.reportSuccess('ui-health');
      connectivity.reportSuccess('api-traffic');
    }
    expect(connectivity.unavailable).toBe(false);
    connectivity.reportFailure('api-health');
    expect(connectivity.unavailable).toBe(true);
    expect(capture).toHaveBeenCalledTimes(1);
    expect(await connectivity.requestRetry()).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(assign).not.toHaveBeenCalled();

    apiAlive = true;
    expect(await connectivity.requestRetry()).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(assign).toHaveBeenCalledWith('/?auth=signin');
  });
});
