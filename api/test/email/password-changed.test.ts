import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SysBOUser } from '@manatos/shared/modern';

const { sendMail } = vi.hoisted(() => ({ sendMail: vi.fn() }));
vi.mock('nodemailer', () => ({
  default: { createTransport: () => ({ sendMail }) },
}));
vi.mock('../../src/logging/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { createEmailService } from '../../src/email/email-service.js';

const user = {
  id: 'user-id',
  name: 'test-user',
  firstName: 'Test <User>',
  email: 'test@example.test',
} as SysBOUser;

const email = createEmailService({
  enabled: true,
  host: 'smtp.example.test',
  port: 587,
  secure: false,
  user: 'smtp-user',
  password: 'smtp-password',
  fromAddress: 'sender@example.test',
  fromName: 'ManatOS',
  tlsRejectUnauthorized: true,
});

describe('password-change notification', () => {
  beforeEach(() => {
    sendMail.mockReset();
    sendMail.mockResolvedValue({ messageId: 'message-id' });
  });

  it('includes a sign-in button, plain-text link and the existing security warning', async () => {
    await email.sendPasswordChangedEmail(user, 'https://ui.example.test/');
    expect(sendMail).toHaveBeenCalledTimes(1);
    const message = sendMail.mock.calls[0]![0];
    expect(message.to).toBe(user.email);
    expect(message.subject).toBe('Your password was changed');
    expect(message.html).toContain('href="https://ui.example.test/"');
    expect(message.html).toContain('Sign in to ManatOS</a>');
    expect(message.html).toContain('Hello <strong>Test &lt;User&gt;</strong>');
    expect(message.html).toContain('If you did not make this change');
    expect(message.text).toContain('https://ui.example.test/');
    expect(message.text).toContain('If you did not make this change');
    expect(message.html).not.toContain('token=');
  });

  it('preserves the legacy notification when no trusted UI address is supplied', async () => {
    await email.sendPasswordChangedEmail(user);
    const message = sendMail.mock.calls[0]![0];
    expect(message.html).not.toContain('Sign in to ManatOS');
    expect(message.text).not.toContain('You can now sign in');
    expect(message.html).toContain('If you did not make this change');
  });
});

describe('account invitation', () => {
  it('uses the existing styled email with an invitation-specific action and exact URL', async () => {
    sendMail.mockReset();
    sendMail.mockResolvedValue({ messageId: 'invitation-id' });
    const url = 'https://uis.example.test/auth/password/reset?token=test';
    await email.sendPasswordResetEmail(user, url, true);
    expect(sendMail).toHaveBeenCalledTimes(1);
    const message = sendMail.mock.calls[0]![0];
    expect(message.to).toBe(user.email);
    expect(message.subject).toContain('Welcome to ManatOS');
    expect(message.html).toContain(`href="${url}"`);
    expect(message.html).toContain('Set your password</a>');
    expect(message.text).toContain(url);
    expect(message.text).toContain('30 minutes');
  });
});

describe('public UIS email destinations', () => {
  beforeEach(() => {
    sendMail.mockReset();
    sendMail.mockResolvedValue({ messageId: 'message-id' });
  });

  it('refuses local and unsupported verification, invitation and recovery links', async () => {
    for (const origin of [
      'http://localhost:3003',
      'https://localhost',
      'https://127.0.0.1',
      'https://[::1]',
      'ftp://ui.example.test',
      'http://127.0.0.1',
      'http://0.0.0.0',
      'http://[::1]',
    ]) {
      const url = `${origin}/auth/password/reset?token=test`;
      await expect(email.sendWelcomeAndVerificationEmail(user, url)).rejects.toMatchObject({
        code: 'EMAIL_DELIVERY_FAILED',
      });
      await expect(email.sendPasswordResetEmail(user, url)).rejects.toMatchObject({
        code: 'EMAIL_DELIVERY_FAILED',
      });
      await expect(email.sendPasswordResetEmail(user, url, true)).rejects.toMatchObject({
        code: 'EMAIL_DELIVERY_FAILED',
      });
    }
    expect(sendMail).not.toHaveBeenCalled();
  });

  it('retains the password-change security notice without an invalid sign-in link', async () => {
    await email.sendPasswordChangedEmail(user, 'https://localhost:3003/');
    expect(sendMail).toHaveBeenCalledTimes(1);
    const message = sendMail.mock.calls[0]![0];
    expect(message.text).toContain('If you did not make this change');
    expect(message.text).not.toContain('localhost');
    expect(message.html).not.toContain('localhost');
  });

  it.each([
    'https://manatos.example-tailnet.ts.net:3003',
    'http://100.64.1.2:3002',
    'http://ui.example.test',
  ])('preserves configured %s links in each mail flow', async (origin) => {
    const verification = `${origin}/_manatos/auth/verify-email?token=test`;
    const recovery = `${origin}/auth/password/reset?token=test`;
    await email.sendWelcomeAndVerificationEmail(user, verification);
    await email.sendPasswordResetEmail(user, recovery);
    await email.sendPasswordResetEmail(user, recovery, true);
    await email.sendPasswordChangedEmail(user, origin);
    expect(sendMail).toHaveBeenCalledTimes(4);
    for (const [index, url] of [verification, recovery, recovery, origin].entries()) {
      const message = sendMail.mock.calls[index]![0];
      expect(message.html).toContain(`href="${url}"`);
      expect(message.text).toContain(url);
    }
  });
});
