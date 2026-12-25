import http from 'http';
import type { AddressInfo } from 'net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { POST as clientError } from '@/app/api/monitoring/client-error/route';
import { checkEnv } from '@/lib/env';
import { isFeatureEnabled, parseFeatureFlags } from '@/lib/featureFlags';
import { logger, setErrorSink, type LogEntry } from '@/lib/logger.util';
import { createErrorReporter, parseDsn, stackFrames } from '@/lib/monitoring/errorTracker';

afterEach(() => {
  setErrorSink(undefined);
  vi.restoreAllMocks();
});

describe('Error tracking', () => {
  it('delivers a redacted event over HTTP in the Sentry envelope format', async () => {
    const received: Array<{ url?: string; auth?: string; body: string }> = [];
    const server = http.createServer((request, response) => {
      let body = '';
      request.on('data', (d) => (body += d));
      request.on('end', () => {
        received.push({ url: request.url, auth: String(request.headers['x-sentry-auth']), body });
        response.end('{}');
      });
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const target = parseDsn(`http://abc123@127.0.0.1:${(server.address() as AddressInfo).port}/42`)!;
      const report = createErrorReporter(target);
      const sent: Promise<boolean>[] = [];
      setErrorSink((entry) => sent.push(report(entry)));

      logger.error('Request failed', {
        route: '/api/pans',
        requestId: 'req-12345678',
        err: new Error('PAN ABCDE1234F for someone@example.com rejected'),
        password: 'hunter2',
      });
      expect(await Promise.all(sent)).toEqual([true]);

      expect(received[0].url).toBe('/api/42/envelope/');
      expect(received[0].auth).toContain('sentry_key=abc123');
      const [header, item, event] = received[0].body.split('\n').map((l) => JSON.parse(l));
      expect(item).toEqual({ type: 'event' });
      expect(event.event_id).toBe(header.event_id);
      expect(event).toMatchObject({ level: 'error', transaction: '/api/pans', tags: { request_id: 'req-12345678', source: 'server' } });
      expect(event.exception.values[0].stacktrace.frames.at(-1).filename).toContain('monitoring.test.ts');
      for (const secret of ['ABCDE1234F', 'someone@example.com', 'hunter2']) expect(received[0].body).not.toContain(secret);
    } finally {
      await new Promise((done) => server.close(done));
    }
  });

  it('limits repeats and volume, and never throws when the tracker is down', async () => {
    const send = vi.fn(async () => new Response('{}'));
    const report = createErrorReporter({ url: 'https://t.example/api/1/envelope/', publicKey: 'k' }, send);
    const entry = (msg: string): LogEntry => ({ time: new Date().toISOString(), level: 'error', msg });
    expect([await report(entry('a')), await report(entry('a'))]).toEqual([true, false]);
    for (let i = 0; i < 50; i++) await report(entry(`e${i}`));
    expect(send).toHaveBeenCalledTimes(30);
    const down = createErrorReporter({ url: 'https://t.example', publicKey: 'k' }, async () => Promise.reject(new Error('offline')));
    expect(await down(entry('x'))).toBe(false);
  });

  it('parses DSNs and browser stacks', () => {
    expect(parseDsn('https://key@o1.ingest.sentry.io/55')).toEqual({ url: 'https://o1.ingest.sentry.io/api/55/envelope/', publicKey: 'key' });
    expect(parseDsn('https://key@host/sub/7')?.url).toBe('https://host/sub/api/7/envelope/');
    for (const bad of [undefined, '', 'nope', 'https://host/1', 'https://key@host/', 'ftp://key@host/1']) expect(parseDsn(bad)).toBeNull();
    expect(stackFrames('TypeError: x\n    at a (https://s/app.js:1:20)\n    at https://s/b.js:3:4').map((f) => f.lineno)).toEqual([3, 1]);
    expect(stackFrames('fn@https://s/app.js:10:5')[0]).toMatchObject({ function: 'fn', lineno: 10 });
  });

  it('accepts browser reports, and rejects ones with query strings or wrong shapes', async () => {
    const entries: LogEntry[] = [];
    setErrorSink((e) => entries.push(e));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const post = (body: unknown) => clientError(new NextRequest('http://localhost/api/monitoring/client-error', { method: 'POST', body: JSON.stringify(body) }));
    expect((await post({ name: 'TypeError', message: 'x is undefined', path: '/settings' })).status).toBe(204);
    expect(entries[0]).toMatchObject({ msg: 'Browser error', source: 'browser', route: '/settings', err: { name: 'TypeError' } });
    expect((await post({ name: 'E', message: 'm', path: '/x?token=1' })).status).toBe(400);
    expect((await post({ name: 'E', message: 'm'.repeat(5000), path: '/' })).status).toBe(400);
    expect((await post('text')).status).toBe(400);
  });
});

describe('Feature flags', () => {
  it('uses defaults, on/off and stable percentages', () => {
    expect(isFeatureEnabled('ai_analysis', 'u', '')).toBe(true);
    expect(isFeatureEnabled('ai_analysis', 'u', 'ai_analysis=off')).toBe(false);
    const users = Array.from({ length: 2000 }, (_, i) => `usr_${i}`);
    const on = (raw: string) => users.filter((u) => isFeatureEnabled('two_factor_setup', u, raw));
    const quarter = on('two_factor_setup=25%');
    expect(quarter.length).toBeGreaterThan(400);
    expect(quarter.length).toBeLessThan(600);
    // Raising the share only adds users.
    const half = new Set(on('two_factor_setup=50%'));
    expect(quarter.every((u) => half.has(u))).toBe(true);
    expect(isFeatureEnabled('two_factor_setup', undefined, 'two_factor_setup=50%')).toBe(false);
  });

  it('reports typos', () => {
    expect(parseFeatureFlags('nope=on, ai_analysis=maybe, two_factor_setup=101%').problems).toHaveLength(3);
  });
});

describe('Environment check', () => {
  const key = 'k'.repeat(40);
  const good = { NODE_ENV: 'production', DATABASE_URL: 'postgres://u:p@h:6543/db', PAN_ENCRYPTION_KEY: key, CRON_SECRET: key };

  it('passes a complete production environment and lists what is missing from an empty one', () => {
    expect(checkEnv(good).errors).toEqual([]);
    const { errors } = checkEnv({ NODE_ENV: 'production' });
    for (const name of ['DATABASE_URL', 'PAN_ENCRYPTION_KEY', 'CRON_SECRET']) expect(errors.join()).toContain(name);
    expect(checkEnv({ NODE_ENV: 'development' }).errors).toEqual([]);
  });

  it('warns rather than fails when an older deployment encrypts with NEXTAUTH_SECRET', () => {
    const report = checkEnv({ ...good, PAN_ENCRYPTION_KEY: undefined, NEXTAUTH_SECRET: key });
    expect(report.errors).toEqual([]);
    expect(report.warnings.join()).toContain('PAN_ENCRYPTION_KEY');
  });

  it('finds placeholders and malformed values without printing them', () => {
    const report = checkEnv({ ...good, PAN_ENCRYPTION_KEY: 'your_pan_encryption_key_here', DATABASE_URL: 'mysql://secret-host', SENTRY_DSN: 'secret-dsn', FEATURE_FLAGS: 'x=on' });
    expect(report.errors).toHaveLength(4);
    expect(JSON.stringify(report)).not.toMatch(/secret-host|secret-dsn|your_pan/);
  });
});
