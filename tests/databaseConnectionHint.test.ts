import { describe, it, expect } from 'vitest';
import { databaseConnectionHint } from '@/db/connectionHint';

describe('databaseConnectionHint', () => {
  it('points Supabase direct-host users at the IPv4 Session pooler', () => {
    const hint = databaseConnectionHint('postgresql://postgres:secret@db.abcdefghijklmnop.supabase.co:5432/postgres');
    expect(hint).toMatch(/IPv6-only/);
    expect(hint).toMatch(/Session pooler/);
  });

  it('handles passwords containing @ (unencoded)', () => {
    expect(databaseConnectionHint('postgresql://postgres:p@ss@db.abcdefghijklmnop.supabase.co:5432/postgres')).toMatch(/pooler/);
  });

  it('gives a pause/credentials hint for the pooler host', () => {
    expect(databaseConnectionHint('postgresql://postgres.abc:pw@aws-0-ap-south-1.pooler.supabase.com:5432/postgres')).toMatch(/paused/);
  });

  it('returns null for other hosts', () => {
    expect(databaseConnectionHint('postgresql://user:pw@localhost:5432/ipolens')).toBeNull();
  });
});
