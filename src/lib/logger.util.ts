/**
 * Structured server logging for IPOLENS.
 *
 * - Production: one JSON object per line ({ time, level, msg, requestId?, ...context }) so Vercel and
 *   log drains can filter by field. Development: a short readable line.
 * - LOG_LEVEL (debug | info | warn | error, default info; debug in development) filters output.
 * - Redaction: values under sensitive keys (password, token, secret, cookie, authorization, pan, ...)
 *   become "[redacted]"; PANs, emails, bearer tokens and connection-string credentials inside any
 *   string are masked. Applies to messages, context and Error messages/stacks.
 */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
export type LogContext = Record<string, unknown>;

export interface LogEntry {
  time: string;
  level: LogLevel;
  msg: string;
  [key: string]: unknown;
}

const LEVELS: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

const SENSITIVE_KEY =
  /pass(word)?|secret|token|authorization|cookie|session|api[-_]?key|private[-_]?key|otp|totp|pin$|^pan$|pan[-_]?(number|encrypted)|salt|hash|credential|phone/i;

const MAX_STRING = 2000;
const MAX_DEPTH = 5;

/** Masks secrets and personal data inside free text. */
export function redactText(input: string): string {
  return input
    .replace(/\b([A-Z]{5})[0-9]{4}([A-Z])\b/gi, (_m, a: string, b: string) => `${a.toUpperCase()}****${b.toUpperCase()}`)
    .replace(/\b([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g, '$1***@$2')
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 [redacted]')
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/)([^\s:/@]*):([^\s@/]+)@/gi, '$1$2:[redacted]@')
    .replace(/\b(sess_|sk_|pk_live_|ghp_|AIza)[A-Za-z0-9_-]{8,}/g, '$1[redacted]')
    .slice(0, MAX_STRING);
}

/** Deep-copies a value with sensitive fields and strings redacted. */
export function redact(value: unknown, depth = 0, seen = new WeakSet<object>()): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return redactText(value);
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'function' || typeof value === 'symbol') return undefined;
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Error) {
    const out: Record<string, unknown> = { name: value.name, message: redactText(value.message) };
    if (value.stack) out.stack = redactText(value.stack.split('\n').slice(0, 8).join('\n'));
    const code = (value as { code?: unknown }).code;
    if (typeof code === 'string' || typeof code === 'number') out.code = code;
    return out;
  }
  if (typeof value !== 'object') return String(value);
  if (seen.has(value)) return '[circular]';
  if (depth >= MAX_DEPTH) return '[truncated]';
  seen.add(value);
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => redact(v, depth + 1, seen));
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    out[k] = SENSITIVE_KEY.test(k) && v !== null && v !== undefined && typeof v !== 'boolean' ? '[redacted]' : redact(v, depth + 1, seen);
  }
  return out;
}

function threshold(): number {
  const configured = process.env.LOG_LEVEL?.toLowerCase() as LogLevel | undefined;
  if (configured && configured in LEVELS) return LEVELS[configured];
  return process.env.NODE_ENV === 'production' ? LEVELS.info : LEVELS.debug;
}

type ErrorSink = (entry: LogEntry) => void;
/** On globalThis because Next.js bundles instrumentation and routes separately, each with its own copy of this module. */
const sinkHolder = globalThis as unknown as { __ipolensErrorSink?: ErrorSink };

/** Also hands every (redacted) error entry to an error tracker. Set in src/instrumentation.ts. */
export function setErrorSink(sink: ErrorSink | undefined): void {
  sinkHolder.__ipolensErrorSink = sink;
}

const BUFFER_LIMIT = 200;

export class Logger {
  private readonly buffer: LogEntry[] = [];

  constructor(private readonly bound: LogContext = {}) {}

  /** A logger that adds the same fields (e.g. requestId, route) to every entry. */
  child(context: LogContext): Logger {
    return new Logger({ ...this.bound, ...context });
  }

  private write(level: LogLevel, msg: string, context?: LogContext): void {
    if (LEVELS[level] < threshold()) return;
    const fields = redact({ ...this.bound, ...(context ?? {}) }) as Record<string, unknown>;
    const entry: LogEntry = { time: new Date().toISOString(), level, msg: redactText(msg), ...fields };

    // Recent entries for tests and diagnostics; already redacted.
    this.buffer.push(entry);
    if (this.buffer.length > BUFFER_LIMIT) this.buffer.splice(0, this.buffer.length - BUFFER_LIMIT);

    const sink = level === 'error' ? console.error : level === 'warn' ? console.warn : level === 'debug' ? console.debug : console.info;
    if (process.env.NODE_ENV === 'production') {
      sink(JSON.stringify(entry));
    } else {
      const extra = Object.keys(fields).length ? ` ${JSON.stringify(fields)}` : '';
      sink(`[${level.toUpperCase()}] ${entry.msg}${extra}`);
    }
    if (level === 'error') sinkHolder.__ipolensErrorSink?.(entry);
  }

  debug = (msg: string, context?: LogContext) => this.write('debug', msg, context);
  info = (msg: string, context?: LogContext) => this.write('info', msg, context);
  warn = (msg: string, context?: LogContext) => this.write('warn', msg, context);
  error = (msg: string, context?: LogContext) => this.write('error', msg, context);

  exportLogs(): LogEntry[] {
    return [...this.buffer];
  }

  clearLogs(): void {
    this.buffer.length = 0;
  }
}

export const logger = new Logger();

/** Header the proxy sets on every request and response. */
export const REQUEST_ID_HEADER = 'x-request-id';

const REQUEST_ID_RE = /^[A-Za-z0-9._-]{8,64}$/;

/** Keeps a caller-supplied id only when it is short and safe to log; otherwise makes a new one. */
export function resolveRequestId(incoming: string | null | undefined): string {
  return incoming && REQUEST_ID_RE.test(incoming) ? incoming : crypto.randomUUID();
}

/** A logger tagged with the request's id (set by src/proxy.ts) and the route name. */
export function requestLogger(request: Request | { headers: Headers }, route?: string): Logger {
  const requestId = request.headers.get(REQUEST_ID_HEADER) ?? undefined;
  return logger.child({ ...(requestId ? { requestId } : {}), ...(route ? { route } : {}) });
}

// Convenience functions (kept for existing callers).
export const log = {
  debug: logger.debug,
  info: logger.info,
  warn: logger.warn,
  error: logger.error,
  export: logger.exportLogs.bind(logger),
  clear: logger.clearLogs.bind(logger),
};
