/** Verification-only deadlines. These are failure guards, not application timing contracts. */
export const verificationTimeouts = Object.freeze({
  test: 60_000,
  hook: 120_000,
  teardown: 120_000,
  step: 30_000,
  integration: 300_000,
});

export const vitestProjectTimeouts = Object.freeze({
  testTimeout: verificationTimeouts.test,
  hookTimeout: verificationTimeouts.hook,
});

export const vitestTimeouts = Object.freeze({
  ...vitestProjectTimeouts,
  teardownTimeout: verificationTimeouts.teardown,
});

/** A test-only watchdog must never leave a pending timer after the operation settles. */
export async function awaitVerificationStep(work, message, timeout = verificationTimeouts.step) {
  let timer;
  try {
    return await Promise.race([
      work,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), timeout);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
