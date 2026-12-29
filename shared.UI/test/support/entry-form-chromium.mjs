/** Isolated, dependency-free Chromium/Edge geometry probe for UIS test suites.
 * Uses the browser's native CSS engine through the DevTools protocol. */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  awaitVerificationStep,
  verificationTimeouts,
} from '../../../shared/test/support/verification-timeouts.mjs';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export const skipHeadlessBrowserTests = process.env['MANATOS_SKIP_HEADLESS_BROWSER_TESTS'] === '1';

function browserExecutable() {
  const paths = [
    process.env['MANATOS_BROWSER_PATH'],
    process.env['CHROME_PATH'],
    process.platform === 'win32'
      ? 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
      : '/usr/bin/chromium',
    process.platform === 'win32'
      ? 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
      : '/usr/bin/google-chrome',
    process.platform === 'win32'
      ? 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
      : '/usr/bin/chromium-browser',
    process.platform === 'win32'
      ? 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'
      : '/opt/google/chrome/chrome',
  ];
  const browser = paths.find((path) => path && existsSync(path));
  if (!browser) {
    throw new Error(
      'UIS browser geometry tests require Edge/Chrome/Chromium. Set MANATOS_BROWSER_PATH to the browser executable.',
    );
  }
  return browser;
}

export async function openLayoutBrowser({
  profile: existingProfile,
  url = 'about:blank',
  allowPopups = false,
} = {}) {
  if (skipHeadlessBrowserTests)
    throw new Error(
      'Headless browser test must be marked for exclusion in development verification.',
    );
  const profile = existingProfile ?? mkdtempSync(join(tmpdir(), 'manatos-uis-browser-'));
  const portFile = join(profile, 'DevToolsActivePort');
  rmSync(portFile, { force: true });
  const flags = [
    '--headless=new',
    '--disable-gpu',
    '--disable-background-networking',
    '--disable-extensions',
    '--no-first-run',
    '--no-default-browser-check',
    '--remote-debugging-port=0',
    `--user-data-dir=${profile}`,
    url,
  ];
  // The IndexedDB concurrency fixture opens an independent tab without a user gesture.
  if (allowPopups) flags.unshift('--disable-popup-blocking');
  if (process.platform !== 'win32') flags.unshift('--no-sandbox', '--disable-dev-shm-usage');
  const browser = spawn(browserExecutable(), flags, { stdio: 'ignore', windowsHide: true });
  let socket;
  let browserDebuggerUrl;
  let nextId = 0;
  const pending = new Map();
  const isRunning = () => browser.exitCode === null && browser.signalCode === null;
  const close = async () => {
    if (socket) socket.close();
    for (const resolve of pending.values()) {
      resolve({ error: { message: 'Browser closed' } });
    }
    pending.clear();
    if (isRunning()) {
      const exited = new Promise((resolve) => browser.once('exit', resolve));
      if (browserDebuggerUrl) {
        let shutdownSocket;
        try {
          // Use the browser-level endpoint so Chromium can flush and close its child processes.
          shutdownSocket = new WebSocket(browserDebuggerUrl);
          const requested = new Promise((resolve, reject) => {
            shutdownSocket.addEventListener('error', reject, { once: true });
            shutdownSocket.addEventListener(
              'open',
              () => {
                try {
                  shutdownSocket.send(JSON.stringify({ id: 1, method: 'Browser.close' }));
                  resolve();
                } catch (error) {
                  reject(error);
                }
              },
              { once: true },
            );
          });
          await awaitVerificationStep(
            Promise.all([requested, exited]),
            'Timed out closing Chromium gracefully.',
            2000,
          );
        } catch {
          // The browser may already have disconnected. Force a stop only if it is still running.
        } finally {
          shutdownSocket?.close();
        }
      }
      if (isRunning()) {
        browser.kill('SIGKILL');
        await awaitVerificationStep(
          exited,
          'Timed out stopping Chromium.',
          verificationTimeouts.test,
        );
      }
    }
    if (existingProfile) return;
    // Windows may need a moment to release the temporary profile locks.
    for (let attempt = 0; attempt < 10; attempt++) {
      try {
        rmSync(profile, { recursive: true, force: true });
        break;
      } catch {
        await sleep(100);
      }
    }
  };
  try {
    let port;
    const deadline = Date.now() + verificationTimeouts.test;
    const remaining = () => Math.max(1, deadline - Date.now());
    while (Date.now() < deadline) {
      if (existsSync(portFile)) {
        try {
          const [portLine, browserPath] = readFileSync(portFile, 'utf8').trim().split(/\r?\n/);
          const candidate = Number(portLine);
          if (Number.isInteger(candidate) && candidate > 0) {
            port = candidate;
            if (browserPath && /^\/devtools\/browser\/[a-z0-9-]+$/i.test(browserPath))
              browserDebuggerUrl = `ws://127.0.0.1:${port}${browserPath}`;
            break;
          }
        } catch (error) {
          // Chromium can temporarily lock this file while writing it on Windows.
          if (!['EBUSY', 'EACCES', 'EPERM', 'ENOENT'].includes(error?.code)) throw error;
        }
      }
      if (browser.exitCode !== null) {
        throw new Error(`Headless browser exited (${browser.exitCode}).`);
      }
      await sleep(100);
    }
    if (!port) throw new Error('Timed out starting headless browser.');
    const response = await fetch(`http://127.0.0.1:${port}/json/list`, {
      signal: AbortSignal.timeout(remaining()),
    });
    const pages = await response.json();
    const page = pages.find((item) => item.type === 'page');
    if (!page?.webSocketDebuggerUrl) {
      throw new Error('No browser page available for UIS tests.');
    }
    socket = new WebSocket(page.webSocketDebuggerUrl);
    await awaitVerificationStep(
      new Promise((resolve, reject) => {
        socket.addEventListener('open', resolve, { once: true });
        socket.addEventListener(
          'error',
          () => reject(new Error('Chromium DevTools connection failed.')),
          { once: true },
        );
      }),
      'Timed out connecting to Chromium DevTools.',
      remaining(),
    );
    socket.addEventListener('message', (event) => {
      const message = JSON.parse(event.data);
      if (!pending.has(message.id)) return;
      pending.get(message.id)(message);
      pending.delete(message.id);
    });
    async function evaluate(expression) {
      const id = ++nextId;
      const result = await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
          pending.delete(id);
          reject(new Error('Timed out evaluating browser layout.'));
        }, verificationTimeouts.test);
        pending.set(id, (message) => {
          clearTimeout(timeout);
          resolve(message);
        });
        socket.send(
          JSON.stringify({
            id,
            method: 'Runtime.evaluate',
            params: { expression, returnByValue: true, awaitPromise: true },
          }),
        );
      });
      if (result.error || result.result?.exceptionDetails) {
        throw new Error(
          `Browser evaluation failed: ${JSON.stringify(result.error ?? result.result.exceptionDetails)}`,
        );
      }
      return result.result?.result?.value;
    }
    return { evaluate, close };
  } catch (error) {
    await close();
    throw error;
  }
}
