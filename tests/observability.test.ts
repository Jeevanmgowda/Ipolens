import { describe, it, expect, vi, afterEach } from 'vitest';
import { NextRequest } from 'next/server';
import { Logger, redact, redactText, requestLogger, resolveRequestId, REQUEST_ID_HEADER } from '@/lib/logger.util';
import { checkReadiness } from '@/lib/health';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('log redaction', () => {
  it('masks PANs, emails, bearer tokens and URL credentials in text', () => {
    const out = redactText(
      'PAN abcde1234f for user@example.com with Bearer abc.def-123 at postgresql://postgres:s3cr3t@db.host:5432/x rediss://:redispass123@cache.upstash.io:6379 https://api.example.com:8443/v1/ipo and sess_0123456789abcdef'
    );
    expect(out).toContain('ABCDE****F');
    expect(out).toContain('u***@example.com');
    expect(out).toContain('Bearer [redacted]');
    expect(out).toContain('postgresql://postgres:[redacted]@db.host:5432/x');
    expect(out).toContain('rediss://:[redacted]@cache.upstash.io:6379');
    expect(out).toContain('https://api.example.com:8443/v1/ipo');
    expect(out).toContain('sess_[redacted]');
    expect(out).not.toMatch(/s3cr3t|redispass123|abc\.def-123|0123456789abcdef|abcde1234f/i);
  });

  it('redacts sensitive keys deeply and serialises errors safely', () => {
    const err = Object.assign(new Error('failed for ABCDE1234F'), { code: 'E1' });
    const out = redact({
      password: 'hunter2',
      nested: { accessToken: 't', panNumber: 'ABCDE1234F', count: 3, ok: true },
      headers: { authorization: 'Bearer x', cookie: 'ipolens_session=abc' },
      err,
    }) as Record<string, unknown>;
    expect(out.password).toBe('[redacted]');
    expect(out.nested).toEqual({ accessToken: '[redacted]', panNumber: '[redacted]', count: 3, ok: true });
    expect(out.headers).toEqual({ authorization: '[redacted]', cookie: '[redacted]' });
    expect(out.err).toMatchObject({ name: 'Error', message: 'failed for ABCDE****F', code: 'E1' });
  });

  it('handles cycles and depth', () => {
    const a: Record<string, unknown> = { name: 'a' };
    a.self = a;
    expect((redact(a) as Record<string, unknown>).self).toBe('[circular]');
  });
});

describe('structured logger', () => {
  it('writes one JSON line per entry in production, with bound fields and redaction', () => {
    vi.stubEnv('NODE_ENV', 'production');
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const log = new Logger().child({ requestId: 'req-12345678', route: '/api/x' });
    log.error('boom for someone@example.com', { token: 'abc', symbol: 'TESTIPO' });
    expect(spy).toHaveBeenCalledTimes(1);
    const entry = JSON.parse(spy.mock.calls[0][0] as string);
    expect(entry).toMatchObject({ level: 'error', msg: 'boom for s***@example.com', requestId: 'req-12345678', route: '/api/x', token: '[redacted]', symbol: 'TESTIPO' });
    expect(typeof entry.time).toBe('string');
  });

  it('respects LOG_LEVEL', () => {
    vi.stubEnv('LOG_LEVEL', 'warn');
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const log = new Logger();
    log.info('hidden');
    log.warn('shown');
    expect(info).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('request ids', () => {
  it('keeps a safe incoming id and replaces anything else', () => {
    expect(resolveRequestId('abcd-1234-efgh')).toBe('abcd-1234-efgh');
    for (const bad of [null, '', 'short', 'x'.repeat(65), 'has space here', '<script>alert(1)</script>']) {
      expect(resolveRequestId(bad)).toMatch(/^[0-9a-f-]{36}$/);
    }
  });

  it('the proxy sets the id on the response and forwards it to handlers', async () => {
    const { proxy } = await import('@/proxy');
    const res = await proxy(new NextRequest('http://localhost/api/healthz', { headers: { [REQUEST_ID_HEADER]: 'client-supplied-1' } }));
    expect(res.headers.get(REQUEST_ID_HEADER)).toBe('client-supplied-1');
    expect(res.headers.get('x-middleware-request-x-request-id')).toBe('client-supplied-1');

    const page = await proxy(new NextRequest('http://localhost/about', { headers: { [REQUEST_ID_HEADER]: 'bad id' } }));
    expect(page.headers.get(REQUEST_ID_HEADER)).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('request loggers carry the id', () => {
    vi.stubEnv('NODE_ENV', 'production');
    const spy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    requestLogger(new Request('http://localhost/x', { headers: { [REQUEST_ID_HEADER]: 'rid-00000001' } }), '/x').warn('w');
    expect(JSON.parse(spy.mock.calls[0][0] as string)).toMatchObject({ requestId: 'rid-00000001', route: '/x' });
  });
});

describe('readiness', () => {
  it('is ready and ok when every dependency answers', async () => {
    const r = await checkReadiness({ pingDatabase: async () => 1, pingRedis: async () => 'PONG' });
    expect(r).toMatchObject({ ready: true, status: 'ok', checks: { database: { state: 'up' }, redis: { state: 'up' } } });
  });

  it('is degraded, not unready, when only Redis is down or on fallback', async () => {
    const down = await checkReadiness({ pingDatabase: async () => 1, pingRedis: async () => Promise.reject(new Error('x')) });
    expect(down).toMatchObject({ ready: true, status: 'degraded' });
    const fallback = await checkReadiness({ pingDatabase: async () => 1, pingRedis: 'fallback' });
    expect(fallback.checks.redis.state).toBe('fallback');
  });

  it('is unavailable when the database is missing, failing or too slow', async () => {
    expect((await checkReadiness({ pingDatabase: null, pingRedis: null })).ready).toBe(false);
    expect((await checkReadiness({ pingDatabase: async () => Promise.reject(new Error('db')), pingRedis: null })).status).toBe('unavailable');
    const slow = await checkReadiness({ pingDatabase: () => new Promise((r) => setTimeout(r, 200)), pingRedis: null, timeoutMs: 20 });
    expect(slow.checks.database.state).toBe('down');
  });

  it('aborts timed-out readiness signals and cancels queued postgres queries via driver .cancel()', async () => {
    let observedSignal: AbortSignal | undefined;
    const res = await checkReadiness({
      pingDatabase: (signal) =>
        new Promise((_, reject) => {
          observedSignal = signal;
          signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        }),
      pingRedis: null,
      timeoutMs: 20,
    });
    expect(res.checks.database.state).toBe('down');
    expect(observedSignal?.aborted).toBe(true);

    // Verify postgres.js query.cancel() dequeues a stalled query instead of letting probes accumulate
    const { default: postgres } = await import('postgres');
    const net = await import('node:net');
    const heldSockets: import('node:net').Socket[] = [];
    const server = net.createServer((sock) => {
      // Accept TCP connection and stall Postgres startup indefinitely
      heldSockets.push(sock);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as import('node:net').AddressInfo).port;
    const client = postgres(`postgres://u:p@127.0.0.1:${port}/db`, {
      max: 1,
      connect_timeout: 10,
      prepare: false,
    });

    try {
      const q = client`select 1`;
      const controller = new AbortController();
      controller.signal.addEventListener('abort', () => Promise.resolve(q.cancel()).catch(() => {}), { once: true });
      const started = Date.now();
      await Promise.race([
        q.catch((err) => {
          expect(String((err as Error)?.message || err)).toMatch(/canceling statement/i);
        }),
        new Promise<void>((resolve) => {
          setTimeout(() => {
            controller.abort();
            resolve();
          }, 30);
        }),
      ]);
      await expect(q).rejects.toThrow(/canceling statement/i);
      expect(Date.now() - started).toBeLessThan(2000);
    } finally {
      heldSockets.forEach((s) => s.destroy());
      await client.end({ timeout: 0 }).catch(() => {});
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('the routes answer without leaking configuration', async () => {
    const { GET: healthz } = await import('@/app/api/healthz/route');
    expect((await healthz()).status).toBe(200);
    vi.stubEnv('RENDER_GIT_COMMIT', 'abc123'); // verify-deployment.yml waits for this value
    expect((await (await healthz()).json()).commit).toBe('abc123');
    vi.stubEnv('RENDER_GIT_COMMIT', undefined);
    const { GET: readyz } = await import('@/app/api/readyz/route');
    const res = await readyz(new Request('http://localhost/api/readyz'));
    const body = await res.json();
    expect([200, 503]).toContain(res.status);
    expect(Object.keys(body.checks)).toEqual(['database', 'redis']);
    expect(JSON.stringify(body)).not.toMatch(/postgres|supabase|upstash|password/i);
  });
});
