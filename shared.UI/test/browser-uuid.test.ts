import { afterEach, describe, expect, it, vi } from 'vitest';
import { uiBrowserUuid } from '../src/browser/browser-uuid.js';

afterEach(() => vi.unstubAllGlobals());

describe('browser UUID generation', () => {
  it('prefers native secure-context randomUUID', () => {
    const uuid = '11111111-1111-4111-8111-111111111111';
    const randomUUID = vi.fn(() => uuid);
    vi.stubGlobal('crypto', { randomUUID });
    expect(uiBrowserUuid()).toBe(uuid);
    expect(randomUUID).toHaveBeenCalledTimes(1);
  });

  it('uses cryptographic bytes with the correct v4 and variant bits on LAN HTTP', () => {
    const getRandomValues = vi.fn((bytes: Uint8Array) => bytes.fill(255));
    vi.stubGlobal('crypto', { getRandomValues });
    expect(uiBrowserUuid()).toBe('ffffffff-ffff-4fff-bfff-ffffffffffff');
    expect(getRandomValues).toHaveBeenCalledTimes(1);
  });

  it('fails explicitly without cryptographically secure randomness', () => {
    vi.stubGlobal('crypto', {});
    expect(() => uiBrowserUuid()).toThrow('Cryptographically secure randomness is unavailable.');
  });
});
