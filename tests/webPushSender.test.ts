import crypto from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { generateVAPIDKeys } from 'web-push';
import { defaultSenders } from '@/lib/services/notification.service';

/** Uses the real web-push library: other tests inject a sender, which hid a breaking library update. */
describe('Web Push sender', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('signs and encrypts a message and tries to deliver it', async () => {
    const keys = generateVAPIDKeys();
    vi.stubEnv('NEXT_PUBLIC_VAPID_PUBLIC_KEY', keys.publicKey);
    vi.stubEnv('VAPID_PRIVATE_KEY', keys.privateKey);
    vi.stubEnv('VAPID_SUBJECT', 'mailto:alerts@ipolens.invalid');
    const browser = crypto.createECDH('prime256v1');
    browser.generateKeys();
    const subscription = {
      endpoint: 'https://127.0.0.1:1/push', // nothing listens here
      keys: { p256dh: browser.getPublicKey('base64url'), auth: crypto.randomBytes(16).toString('base64url') },
    };
    // Reaching the network means the keys were accepted and the payload was encrypted.
    await expect(defaultSenders.webPush(subscription, '{"title":"Test"}')).rejects.toMatchObject({ code: 'ECONNREFUSED' });
  });
});
