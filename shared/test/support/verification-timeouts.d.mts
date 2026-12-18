export const verificationTimeouts: Readonly<{
  test: number;
  hook: number;
  teardown: number;
  step: number;
  integration: number;
}>;

export const vitestProjectTimeouts: Readonly<{
  testTimeout: number;
  hookTimeout: number;
}>;

export const vitestTimeouts: typeof vitestProjectTimeouts & Readonly<{ teardownTimeout: number }>;

export function awaitVerificationStep<T>(
  work: PromiseLike<T>,
  message: string,
  timeout?: number,
): Promise<T>;
