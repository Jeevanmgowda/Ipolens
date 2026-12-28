import type { LogEntry } from '@/lib/logger.util';

/**
 * Sends errors to a central tracker over Sentry's envelope protocol, so SENTRY_DSN can point at
 * Sentry or a self-hosted compatible server (GlitchTip, Bugsink) without an SDK in the bundle.
 * Without SENTRY_DSN nothing is sent and errors are only in the structured logs.
 *
 * Events are built from log entries, which logger.util has already redacted (PANs, emails,
 * tokens). No user id, IP address, cookies, headers or query strings are added.
 */

export interface TrackerTarget {
  url: string;
  publicKey: string;
}

export function parseDsn(dsn: string | undefined): TrackerTarget | null {
  if (!dsn) return null;
  try {
    const { protocol, host, username, pathname } = new URL(dsn);
    const path = pathname.split('/').filter(Boolean);
    const project = path.pop();
    if (!/^https?:$/.test(protocol) || !username || !project || !/^\w+$/.test(project)) return null;
    return { url: `${protocol}//${host}${path.map((p) => `/${p}`).join('')}/api/${project}/envelope/`, publicKey: username };
  } catch {
    return null;
  }
}

export function appEnvironment(env: Record<string, string | undefined> = process.env): string {
  return env.APP_ENV || env.VERCEL_ENV || env.NODE_ENV || 'development';
}

interface Frame {
  function?: string;
  filename: string;
  lineno: number;
  colno: number;
  in_app: boolean;
}

/** Sentry wants the oldest call first, the reverse of a JavaScript stack. */
export function stackFrames(stack: string | undefined): Frame[] {
  const frames: Frame[] = [];
  for (const line of (stack ?? '').split('\n')) {
    const match = /^\s*at (?:(.+?) \()?(.+?):(\d+):(\d+)\)?$/.exec(line) ?? /^(.*?)@(.+?):(\d+):(\d+)$/.exec(line);
    if (!match) continue;
    const [, fn, filename, lineno, colno] = match;
    frames.push({ function: fn || undefined, filename, lineno: Number(lineno), colno: Number(colno), in_app: !filename.includes('node_modules') });
  }
  return frames.reverse();
}

export function buildEnvelope(entry: LogEntry): string {
  const { time, level, msg, err, route, requestId, source, ...rest } = entry;
  const error = (err && typeof err === 'object' ? err : {}) as { name?: string; message?: string; stack?: string };
  const eventId = crypto.randomUUID().replaceAll('-', '');
  const event = {
    event_id: eventId,
    timestamp: time,
    level: level === 'warn' ? 'warning' : level,
    platform: 'javascript',
    environment: appEnvironment(),
    release: process.env.RENDER_GIT_COMMIT || process.env.VERCEL_GIT_COMMIT_SHA,
    transaction: typeof route === 'string' ? route : undefined,
    message: { formatted: msg },
    exception: error.message
      ? { values: [{ type: error.name || 'Error', value: error.message, stacktrace: { frames: stackFrames(error.stack) } }] }
      : undefined,
    tags: { source: typeof source === 'string' ? source : 'server', ...(typeof requestId === 'string' ? { request_id: requestId } : {}) },
    extra: rest,
  };
  return [{ event_id: eventId, sent_at: new Date().toISOString() }, { type: 'event' }, event].map((part) => JSON.stringify(part)).join('\n');
}

const WINDOW_MS = 60_000;
const MAX_PER_WINDOW = 30;

/**
 * A reporter with its own limits: each distinct error once a minute and at most 30 events a minute
 * per instance, so an outage does not use up the tracker's quota or slow requests down.
 */
export function createErrorReporter(target: TrackerTarget, send: typeof fetch = fetch) {
  let recent = new Map<string, number>();
  return async (entry: LogEntry): Promise<boolean> => {
    const now = Date.now();
    recent = new Map([...recent].filter(([, at]) => now - at < WINDOW_MS));
    const key = `${entry.msg}|${String(entry.route)}|${(entry.err as { message?: string } | undefined)?.message}`;
    if (recent.has(key) || recent.size >= MAX_PER_WINDOW) return false;
    recent.set(key, now);
    try {
      const response = await send(target.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-sentry-envelope',
          'X-Sentry-Auth': `Sentry sentry_version=7, sentry_client=ipolens/1.0, sentry_key=${target.publicKey}`,
        },
        body: buildEnvelope(entry),
        signal: AbortSignal.timeout(3000),
      });
      return response.ok;
    } catch {
      return false; // The error is in the logs already; never log here, that would report again.
    }
  };
}
