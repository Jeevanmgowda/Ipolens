import { afterEach, describe, expect, it, vi } from 'vitest';
import { pushErrorMessage, urlBase64ToUint8Array } from '@/lib/client/webPush';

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
