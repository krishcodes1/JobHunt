import { describe, it, expect, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import { runMigrations } from '../../apps/main/src/db/migrate';
import { InterviewPrepsRepo } from '../../apps/main/src/db/repositories/interview-preps';

describe('InterviewPrepsRepo', () => {
  let db: Database.Database;

  beforeEach(() => {
    db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    runMigrations(db);
    // Seed a user + job so the FK on job_id is satisfied.
    db.prepare("INSERT INTO users (id, name, email) VALUES (1, 'Test', 't@t')").run();
    db.prepare(
      "INSERT INTO jobs (id, user_id, url, source) VALUES (101, 1, 'https://x/y', 'paste')",
    ).run();
  });

  it('creates and retrieves a prep by id', () => {
    const repo = new InterviewPrepsRepo(db);
    const id = repo.create({
      job_id: 101,
      round_type: 'behavioral',
      pack_md: JSON.stringify({ questions: [], talking_points: [], questions_for_them: [], flashcards: [] }),
    });
    const row = repo.getById(id);
    expect(row?.job_id).toBe(101);
    expect(row?.round_type).toBe('behavioral');
    expect(row?.pack_md).toContain('questions');
    expect(typeof row?.created_at).toBe('number');
  });

  it('lists all preps for a job, most recent first', () => {
    const repo = new InterviewPrepsRepo(db);
    const first = repo.create({ job_id: 101, round_type: 'behavioral', pack_md: '{"a":1}' });
    const second = repo.create({ job_id: 101, round_type: 'technical', pack_md: '{"b":2}' });
    const third = repo.create({ job_id: 101, round_type: 'onsite', pack_md: '{"c":3}' });

    const list = repo.listByJob(101);
    expect(list).toHaveLength(3);
    // Most recent is returned first (by id desc tiebreak on identical timestamps).
    expect(list[0].id).toBe(third);
    expect(list[2].id).toBe(first);
    expect(list.map(p => p.round_type)).toEqual(['onsite', 'technical', 'behavioral']);
    void second;
  });

  it('returns an empty list for a job with no preps', () => {
    const repo = new InterviewPrepsRepo(db);
    expect(repo.listByJob(101)).toEqual([]);
  });

  it('latestForRound returns the most recent pack for a specific round type', () => {
    const repo = new InterviewPrepsRepo(db);
    repo.create({ job_id: 101, round_type: 'technical', pack_md: '{"v":"old"}' });
    const newer = repo.create({ job_id: 101, round_type: 'technical', pack_md: '{"v":"new"}' });
    repo.create({ job_id: 101, round_type: 'behavioral', pack_md: '{"unrelated":true}' });

    const latest = repo.latestForRound(101, 'technical');
    expect(latest?.id).toBe(newer);
    expect(latest?.pack_md).toContain('"new"');
  });

  it('scopes queries by job_id', () => {
    db.prepare(
      "INSERT INTO jobs (id, user_id, url, source) VALUES (202, 1, 'https://other', 'paste')",
    ).run();
    const repo = new InterviewPrepsRepo(db);
    repo.create({ job_id: 101, round_type: 'behavioral', pack_md: '{"job":101}' });
    repo.create({ job_id: 202, round_type: 'behavioral', pack_md: '{"job":202}' });

    expect(repo.listByJob(101)).toHaveLength(1);
    expect(repo.listByJob(202)).toHaveLength(1);
    expect(repo.listByJob(101)[0].pack_md).toContain('101');
  });
});

describe('v8 → v9 migration', () => {
  it('creates the job_interview_preps table when advancing from a pre-v9 db', () => {
    // Simulate a defensive scenario: the db is at v4 (the current baseline as of
    // this branch), Phase 6a (v8 cover letters) has NOT been applied, and we
    // jump straight from v4 to v9. The v9 migration must still land cleanly.
    const olddb = new Database(':memory:');
    olddb.exec(`
      CREATE TABLE users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        email TEXT NOT NULL UNIQUE,
        created_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
      );
      CREATE TABLE jobs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        url TEXT NOT NULL,
        title TEXT, company TEXT, jd_text TEXT,
        source TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'queued',
        created_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
      );
      CREATE TABLE schema_version (version INTEGER PRIMARY KEY);
      INSERT INTO schema_version (version) VALUES (4);
      INSERT INTO users (id, name, email) VALUES (1, 'X', 'x@x');
      INSERT INTO jobs (id, user_id, url, source) VALUES (1, 1, 'https://x', 'paste');
    `);

    runMigrations(olddb);

    const tables = olddb
      .prepare(`SELECT name FROM sqlite_master WHERE type='table'`)
      .all() as Array<{ name: string }>;
    expect(tables.map(t => t.name)).toContain('job_interview_preps');

    const cols = olddb
      .prepare(`PRAGMA table_info(job_interview_preps)`)
      .all() as Array<{ name: string }>;
    expect(cols.map(c => c.name)).toEqual(
      expect.arrayContaining(['id', 'job_id', 'round_type', 'pack_md', 'created_at']),
    );

    const ver = olddb
      .prepare('SELECT version FROM schema_version')
      .get() as { version: number };
    expect(ver.version).toBe(11);

    // Index exists for fast per-job lookup.
    const idx = olddb
      .prepare(`SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='job_interview_preps'`)
      .all() as Array<{ name: string }>;
    expect(idx.map(i => i.name)).toContain('idx_interview_preps_job');
  });

  it('v9 migration is idempotent on a db that already has the table (sibling-phase safety)', () => {
    // If a sibling phase somehow creates the table first (unlikely but
    // defensive), our migration should not throw. Simulates running v9
    // against a db where the table pre-exists at v8.
    const existingDb = new Database(':memory:');
    existingDb.exec(`
      CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT, email TEXT UNIQUE, created_at INTEGER DEFAULT (strftime('%s','now')));
      CREATE TABLE jobs (id INTEGER PRIMARY KEY, user_id INTEGER, url TEXT, source TEXT, status TEXT DEFAULT 'queued', created_at INTEGER DEFAULT (strftime('%s','now')));
      CREATE TABLE job_interview_preps (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        job_id INTEGER NOT NULL REFERENCES jobs(id),
        round_type TEXT NOT NULL,
        pack_md TEXT NOT NULL,
        created_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
      );
      CREATE TABLE schema_version (version INTEGER PRIMARY KEY);
      INSERT INTO schema_version (version) VALUES (8);
    `);

    expect(() => runMigrations(existingDb)).not.toThrow();
    const ver = existingDb
      .prepare('SELECT version FROM schema_version')
      .get() as { version: number };
    expect(ver.version).toBe(11);
  });
});
