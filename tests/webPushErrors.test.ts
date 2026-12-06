import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  disablePushNotifications,
  isIosDevice,
  isPushSupported,
  isStandalonePwa,
  pushErrorMessage,
  urlBase64ToUint8Array,
} from '@/lib/client/webPush';

const abort = Object.assign(new Error('Registration failed - push service error'), { name: 'AbortError' });

describe('pushErrorMessage', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('tells Brave users which setting to turn on', () => {
    vi.stubGlobal('navigator', { brave: {} });
    expect(pushErrorMessage(abort)).toMatch(/Use Google services for push messaging/);
  });

  it('explains a refused push service in other browsers', () => {
    vi.stubGlobal('navigator', {});
    expect(pushErrorMessage(abort)).toMatch(/push service refused/);
    expect(pushErrorMessage(abort)).not.toMatch(/Registration failed/);
  });

  it('explains blocked notifications and keeps other messages', () => {
    expect(pushErrorMessage(Object.assign(new Error('denied'), { name: 'NotAllowedError' }))).toMatch(/blocked/);
    expect(pushErrorMessage(new Error('Could not register this browser.'))).toBe('Could not register this browser.');
    expect(pushErrorMessage(null)).toBe('Could not turn on push alerts.');
  });
});

describe('urlBase64ToUint8Array', () => {
  it('decodes URL-safe base64 without padding', () => {
    expect(Array.from(urlBase64ToUint8Array('AQID-_8'))).toEqual([1, 2, 3, 251, 255]);
  });
});

describe('mobile PWA and push detection', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('detects iOS devices via userAgent or iPadOS touch MacIntel', () => {
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)' });
    expect(isIosDevice()).toBe(true);

    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Macintosh)', platform: 'MacIntel', maxTouchPoints: 5 });
    expect(isIosDevice()).toBe(true);

    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Linux; Android 14)', platform: 'Linux', maxTouchPoints: 5 });
    expect(isIosDevice()).toBe(false);
  });

  it('detects standalone PWA mode and push support safely', () => {
    vi.stubGlobal('window', { matchMedia: () => ({ matches: true }) });
    vi.stubGlobal('navigator', { standalone: false });
    expect(isStandalonePwa()).toBe(true);
    expect(isPushSupported()).toBe(false);
  });

  it('propagates getSubscription errors in disablePushNotifications while treating missing subscription as no-op', async () => {
    vi.stubGlobal('window', { PushManager: {}, Notification: {} });
    vi.stubGlobal('navigator', {
      serviceWorker: {
        getRegistration: async () => ({
          pushManager: {
            getSubscription: async () => {
              throw new Error('push lookup failed');
            },
          },
        }),
      },
    });
    await expect(disablePushNotifications()).rejects.toThrow('push lookup failed');

    vi.stubGlobal('navigator', {
      serviceWorker: {
        getRegistration: async () => undefined,
      },
    });
    await expect(disablePushNotifications()).resolves.toBeUndefined();
  });
});
