import { describe, it, expect, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import { runMigrations } from '../../apps/main/src/db/migrate';
import { JobsRepo } from '../../apps/main/src/db/repositories/jobs';

describe('db schema + jobs repo', () => {
  let db: Database.Database;
  beforeEach(() => {
    db = new Database(':memory:');
    // Match production behavior: client.ts enables FKs.
    db.pragma('foreign_keys = ON');
    runMigrations(db);
    // Seed a user so jobs FK to users(id) is satisfied.
    db.prepare("INSERT INTO users (id, name, email) VALUES (1, 'Test', 't@t')").run();
  });

  it('inserts a job and retrieves it by id', () => {
    const repo = new JobsRepo(db);
    const id = repo.insert({ user_id: 1, url: 'https://boards.greenhouse.io/foo/jobs/1', source: 'paste' });
    const job = repo.getById(id);
    expect(job?.url).toBe('https://boards.greenhouse.io/foo/jobs/1');
    expect(job?.status).toBe('queued');
  });

  it('updates job status', () => {
    const repo = new JobsRepo(db);
    const id = repo.insert({ user_id: 1, url: 'https://x.com', source: 'paste' });
    repo.updateStatus(id, 'extracted');
    expect(repo.getById(id)?.status).toBe('extracted');
  });

  it('v2 fresh-DB schema exposes profile columns with empty-string defaults', () => {
    // The existing beforeEach already ran runMigrations on a fresh :memory: DB.
    // Seed a user and read profile columns back.
    db.prepare(`INSERT INTO users (id, name, email) VALUES (2, 'Kris', 'kris@x')`).run();
    const u = db.prepare('SELECT phone, linkedin_url, work_auth_status FROM users WHERE id = 2').get() as any;
    expect(u.phone).toBe('');
    expect(u.linkedin_url).toBe('');
    expect(u.work_auth_status).toBe('');
  });

  it('migrates a simulated v1 database to v2 by adding profile columns', () => {
    const v1db = new Database(':memory:');
    // Build a minimal v1 shape (pre-profile users + pre-artifacts applications).
    v1db.exec(`
      CREATE TABLE users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        email TEXT NOT NULL UNIQUE,
        created_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
      );
      CREATE TABLE resume_versions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        base_md TEXT NOT NULL,
        all_skills_md TEXT NOT NULL DEFAULT '',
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
      CREATE TABLE applications (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        job_id INTEGER NOT NULL,
        resume_version_id INTEGER NOT NULL,
        tailored_md TEXT NOT NULL,
        tailored_pdf_path TEXT,
        filled_fields_json TEXT,
        mode TEXT NOT NULL,
        outcome TEXT,
        submitted_at INTEGER
      );
      CREATE TABLE schema_version (version INTEGER PRIMARY KEY);
      INSERT INTO schema_version (version) VALUES (1);
      INSERT INTO users (id, name, email) VALUES (1, 'Existing', 'existing@x');
    `);

    runMigrations(v1db);

    const u = v1db.prepare('SELECT phone, linkedin_url, needs_sponsorship FROM users WHERE id = 1').get() as any;
    expect(u.phone).toBe('');
    expect(u.linkedin_url).toBe('');
    expect(u.needs_sponsorship).toBe('');

    // applications got new columns too
    const cols = v1db.prepare(`PRAGMA table_info(applications)`).all() as Array<{name: string}>;
    const names = cols.map(c => c.name);
    expect(names).toContain('screenshot_path');
    expect(names).toContain('apply_form_url');

    const ver = v1db.prepare('SELECT version FROM schema_version').get() as { version: number };
    expect(ver.version).toBe(8);
  });

  it('migrates a v2 database to v3 by adding standard-question columns', () => {
    const v2db = new Database(':memory:');
    // v2 shape (name/email without the new columns)
    v2db.exec(`
      CREATE TABLE users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        email TEXT NOT NULL UNIQUE,
        phone TEXT NOT NULL DEFAULT '',
        location TEXT NOT NULL DEFAULT '',
        linkedin_url TEXT NOT NULL DEFAULT '',
        github_url TEXT NOT NULL DEFAULT '',
        portfolio_url TEXT NOT NULL DEFAULT '',
        work_auth_status TEXT NOT NULL DEFAULT '',
        needs_sponsorship TEXT NOT NULL DEFAULT '',
        preferred_start TEXT NOT NULL DEFAULT '',
        willing_to_relocate TEXT NOT NULL DEFAULT '',
        pronouns TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
      );
      CREATE TABLE schema_version (version INTEGER PRIMARY KEY);
      INSERT INTO schema_version (version) VALUES (2);
      INSERT INTO users (id, name, email) VALUES (1, 'Existing', 'existing@x');
    `);
    runMigrations(v2db);
    const u = v2db.prepare('SELECT over_18, felony_conviction, desired_salary FROM users WHERE id = 1').get() as any;
    expect(u.over_18).toBe('');
    expect(u.felony_conviction).toBe('');
    expect(u.desired_salary).toBe('');
    const ver = v2db.prepare('SELECT version FROM schema_version').get() as { version: number };
    expect(ver.version).toBe(8);
  });

  it('migrates a v3 database to v4 by adding site_credentials table', () => {
    const v3db = new Database(':memory:');
    // Minimal v3 shape
    v3db.exec(`
      CREATE TABLE schema_version (version INTEGER PRIMARY KEY);
      INSERT INTO schema_version (version) VALUES (3);
      CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')));
    `);

    runMigrations(v3db);

    const tables = v3db.prepare(`SELECT name FROM sqlite_master WHERE type='table'`).all() as Array<{ name: string }>;
    expect(tables.map(t => t.name)).toContain('site_credentials');

    const cols = v3db.prepare(`PRAGMA table_info(site_credentials)`).all() as Array<{ name: string }>;
    expect(cols.map(c => c.name)).toEqual(expect.arrayContaining(['id', 'domain', 'email', 'created_at']));

    const ver = v3db.prepare('SELECT version FROM schema_version').get() as { version: number };
    expect(ver.version).toBe(8);
  });

  it('runMigrations is idempotent (running twice is safe)', () => {
    runMigrations(db); // already ran in beforeEach; run again
    const ver = db.prepare('SELECT version FROM schema_version').get() as { version: number };
    expect(ver.version).toBe(8);
  });

  it('v8 fresh-DB schema exposes cover_letter_md on applications', () => {
    const cols = db.prepare(`PRAGMA table_info(applications)`).all() as Array<{ name: string }>;
    expect(cols.map(c => c.name)).toContain('cover_letter_md');
  });

  it('migrates a v7 database to v8 by adding cover_letter_md to applications', () => {
    const v7db = new Database(':memory:');
    // Minimal v7 shape — applications without cover_letter_md.
    v7db.exec(`
      CREATE TABLE schema_version (version INTEGER PRIMARY KEY);
      INSERT INTO schema_version (version) VALUES (7);
      CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE);
      CREATE TABLE resume_versions (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, base_md TEXT NOT NULL, all_skills_md TEXT NOT NULL DEFAULT '');
      CREATE TABLE jobs (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, url TEXT NOT NULL, source TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'queued');
      CREATE TABLE applications (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        job_id INTEGER NOT NULL,
        resume_version_id INTEGER NOT NULL,
        tailored_md TEXT NOT NULL,
        tailored_pdf_path TEXT,
        filled_fields_json TEXT,
        screenshot_path TEXT,
        apply_form_url TEXT,
        mode TEXT NOT NULL,
        outcome TEXT,
        submitted_at INTEGER
      );
    `);

    runMigrations(v7db);

    const cols = v7db.prepare(`PRAGMA table_info(applications)`).all() as Array<{ name: string }>;
    expect(cols.map(c => c.name)).toContain('cover_letter_md');

    const ver = v7db.prepare('SELECT version FROM schema_version').get() as { version: number };
    expect(ver.version).toBe(8);
  });
});
