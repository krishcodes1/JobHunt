import { describe, it, expect, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import { runMigrations } from '../../../apps/main/src/db/migrate';
import { ResearchCacheRepo } from '../../../apps/main/src/db/repositories/research-cache';

describe('ResearchCacheRepo', () => {
  let db: Database.Database;
  let repo: ResearchCacheRepo;
  beforeEach(() => {
    db = new Database(':memory:');
    runMigrations(db);
    repo = new ResearchCacheRepo(db);
  });

  it('upserts and reads back a row', () => {
    repo.upsert({ company_slug: 'stripe', signal_type: 'salary', data_json: '{"ok":true}', fetched_at: 1_000 });
    const row = repo.get('stripe', 'salary');
    expect(row).toBeDefined();
    expect(row!.data_json).toBe('{"ok":true}');
    expect(row!.fetched_at).toBe(1_000);
  });

  it('upsert replaces the prior row on conflict', () => {
    repo.upsert({ company_slug: 'stripe', signal_type: 'salary', data_json: '{"v":1}', fetched_at: 1 });
    repo.upsert({ company_slug: 'stripe', signal_type: 'salary', data_json: '{"v":2}', fetched_at: 2 });
    const row = repo.get('stripe', 'salary');
    expect(row!.data_json).toBe('{"v":2}');
    expect(row!.fetched_at).toBe(2);
  });

  it('isFresh honors the TTL boundary', () => {
    const row = { id: 1, company_slug: 's', signal_type: 'tech', data_json: '{}', fetched_at: 100 };
    expect(repo.isFresh(row, 60, 150)).toBe(true);   // 50s old, TTL 60s → fresh
    expect(repo.isFresh(row, 60, 160)).toBe(false);  // 60s old, exactly at TTL → stale
    expect(repo.isFresh(row, 60, 200)).toBe(false);
    expect(repo.isFresh(undefined, 60, 150)).toBe(false);
  });

  it('invalidate(slug, type) drops only that signal; invalidate(slug) drops all', () => {
    repo.upsert({ company_slug: 'stripe', signal_type: 'salary', data_json: '{}', fetched_at: 1 });
    repo.upsert({ company_slug: 'stripe', signal_type: 'tech',   data_json: '{}', fetched_at: 1 });
    repo.invalidate('stripe', 'salary');
    expect(repo.get('stripe', 'salary')).toBeUndefined();
    expect(repo.get('stripe', 'tech')).toBeDefined();
    repo.invalidate('stripe');
    expect(repo.get('stripe', 'tech')).toBeUndefined();
  });
});
