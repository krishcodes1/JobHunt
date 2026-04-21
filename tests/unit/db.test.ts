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
    expect(ver.version).toBe(11);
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
    expect(ver.version).toBe(11);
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
    expect(ver.version).toBe(11);
  });

  it('migrates a v6 database to v7 by adding company_research_cache table', () => {
    const v6db = new Database(':memory:');
    // Minimal v6 shape — reserved phases 2a/3a would have populated v5/v6,
    // but Phase 4 doesn't need any of that to light up; we only care that a
    // jump from v6 → v7 creates the research cache table.
    v6db.exec(`
      CREATE TABLE schema_version (version INTEGER PRIMARY KEY);
      INSERT INTO schema_version (version) VALUES (6);
      CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')));
    `);

    runMigrations(v6db);

    const tables = v6db.prepare(`SELECT name FROM sqlite_master WHERE type='table'`).all() as Array<{ name: string }>;
    expect(tables.map(t => t.name)).toContain('company_research_cache');

    const cols = v6db.prepare(`PRAGMA table_info(company_research_cache)`).all() as Array<{ name: string }>;
    expect(cols.map(c => c.name)).toEqual(
      expect.arrayContaining(['id', 'company_slug', 'signal_type', 'data_json', 'fetched_at']),
    );

    // UNIQUE(company_slug, signal_type) is enforced.
    v6db.prepare(
      `INSERT INTO company_research_cache (company_slug, signal_type, data_json, fetched_at) VALUES (?, ?, ?, ?)`,
    ).run('stripe', 'salary', '{}', 1_700_000_000);
    expect(() =>
      v6db.prepare(
        `INSERT INTO company_research_cache (company_slug, signal_type, data_json, fetched_at) VALUES (?, ?, ?, ?)`,
      ).run('stripe', 'salary', '{}', 1_700_000_001),
    ).toThrow(/UNIQUE/);

    const ver = v6db.prepare('SELECT version FROM schema_version').get() as { version: number };
    expect(ver.version).toBe(11);
  });

  it('runMigrations is idempotent (running twice is safe)', () => {
    runMigrations(db); // already ran in beforeEach; run again
    const ver = db.prepare('SELECT version FROM schema_version').get() as { version: number };
    expect(ver.version).toBe(11);
  });

  it('v6 fresh-DB schema exposes pipeline columns with sensible defaults', () => {
    // A brand-new v6 DB — the beforeEach already ran migrations.
    const id = new JobsRepo(db).insert({ user_id: 1, url: 'https://x.com/v6-default', source: 'paste' });
    const job = new JobsRepo(db).getById(id);
    expect(job?.pipeline_state).toBe('applied');
    expect(job?.pipeline_notes).toBe('');
    // Unset until the user or an auto-transition touches it.
    expect(job?.pipeline_updated_at).toBeNull();
  });

  it('migrates a v5 database to v6 by adding pipeline columns to jobs', () => {
    const v5db = new Database(':memory:');
    // Simulate a pre-3a database that landed at v5 (Phase 1c server refactor).
    // The v5 migration is a no-op in this repo — Phase 3a skips straight to
    // v6 for the pipeline columns.
    v5db.exec(`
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
      INSERT INTO schema_version (version) VALUES (5);
      INSERT INTO users (id, name, email) VALUES (1, 'Existing', 'existing@x');
      INSERT INTO jobs (id, user_id, url, source) VALUES (10, 1, 'https://legacy.example.com/job/1', 'paste');
    `);

    runMigrations(v5db);

    // New columns exist …
    const cols = v5db.prepare(`PRAGMA table_info(jobs)`).all() as Array<{ name: string }>;
    const names = cols.map(c => c.name);
    expect(names).toContain('pipeline_state');
    expect(names).toContain('pipeline_notes');
    expect(names).toContain('pipeline_updated_at');

    // … and existing rows carry the default values cleanly.
    const row = v5db.prepare(
      `SELECT pipeline_state, pipeline_notes, pipeline_updated_at FROM jobs WHERE id = 10`
    ).get() as any;
    expect(row.pipeline_state).toBe('applied');
    expect(row.pipeline_notes).toBe('');
    expect(row.pipeline_updated_at).toBeNull();

    const ver = v5db.prepare('SELECT version FROM schema_version').get() as { version: number };
    expect(ver.version).toBe(11);
  });

  it('v6 migration is idempotent (re-running against a v6 DB does not throw)', () => {
    // beforeEach already put `db` at v6.
    expect(() => runMigrations(db)).not.toThrow();
    expect(() => runMigrations(db)).not.toThrow();
  });

  it('updatePipeline writes state, notes, and bumps pipeline_updated_at', () => {
    const repo = new JobsRepo(db);
    const id = repo.insert({ user_id: 1, url: 'https://x.com/pipeline-1', source: 'paste' });

    // Fresh row: default state, empty notes, never touched.
    const before = repo.getById(id);
    expect(before?.pipeline_state).toBe('applied');
    expect(before?.pipeline_notes).toBe('');
    expect(before?.pipeline_updated_at).toBeNull();

    repo.updatePipeline(id, { state: 'phone_screen', notes: 'Recruiter Jane, Tue 10am.' });

    const after = repo.getById(id);
    expect(after?.pipeline_state).toBe('phone_screen');
    expect(after?.pipeline_notes).toBe('Recruiter Jane, Tue 10am.');
    // Populated with an epoch-second timestamp — just verify it's numeric
    // and recent enough that we know the UPDATE ran.
    expect(typeof after?.pipeline_updated_at).toBe('number');
    const nowSec = Math.floor(Date.now() / 1000);
    expect(Math.abs((after?.pipeline_updated_at ?? 0) - nowSec)).toBeLessThan(5);
  });

  it('updatePipeline overwrites prior notes on subsequent calls', () => {
    const repo = new JobsRepo(db);
    const id = repo.insert({ user_id: 1, url: 'https://x.com/pipeline-2', source: 'paste' });

    repo.updatePipeline(id, { state: 'response', notes: 'first note' });
    repo.updatePipeline(id, { state: 'onsite',   notes: 'second note' });

    const after = repo.getById(id);
    expect(after?.pipeline_state).toBe('onsite');
    expect(after?.pipeline_notes).toBe('second note');
  });

  it('updatePipeline rejects non-canonical pipeline states', () => {
    const repo = new JobsRepo(db);
    const id = repo.insert({ user_id: 1, url: 'https://x.com/pipeline-3', source: 'paste' });
    expect(() => repo.updatePipeline(id, { state: 'accepted' as any, notes: '' }))
      .toThrow(/Invalid pipeline_state/);
    // DB unchanged — the default sticks.
    expect(repo.getById(id)?.pipeline_state).toBe('applied');
  });

  it('jobs list query returns the pipeline columns in expected shape', () => {
    const repo = new JobsRepo(db);
    repo.insert({ user_id: 1, url: 'https://x.com/list-1', source: 'paste' });
    const jobs = repo.listByUser(1);
    expect(jobs.length).toBeGreaterThan(0);
    for (const j of jobs) {
      expect(j.pipeline_state).toBe('applied');
      expect(j.pipeline_notes).toBe('');
      expect(j.pipeline_updated_at).toBeNull();
    }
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
    expect(ver.version).toBe(11);
  });

  it('v10 fresh-DB schema exposes the common-application-answers columns', () => {
    // The beforeEach already migrated to v10. Seed a user and confirm all 14
    // new columns come back as empty strings (sensible "unset" signal).
    db.prepare(`INSERT INTO users (id, name, email) VALUES (9, 'Kris', 'kris@v10')`).run();
    const u = db.prepare(`
      SELECT
        start_date_flexibility, start_date_specific,
        currently_employed, current_employer, notice_period,
        work_mode_preference,
        salary_min, salary_max, salary_type,
        travel_willingness, availability_weekends, availability_evenings, overtime_willing,
        has_drivers_license, languages_spoken
      FROM users WHERE id = 9
    `).get() as any;
    expect(u.start_date_flexibility).toBe('');
    expect(u.start_date_specific).toBe('');
    expect(u.currently_employed).toBe('');
    expect(u.current_employer).toBe('');
    expect(u.notice_period).toBe('');
    expect(u.work_mode_preference).toBe('');
    expect(u.salary_min).toBe('');
    expect(u.salary_max).toBe('');
    expect(u.salary_type).toBe('');
    expect(u.travel_willingness).toBe('');
    expect(u.availability_weekends).toBe('');
    expect(u.availability_evenings).toBe('');
    expect(u.overtime_willing).toBe('');
    expect(u.has_drivers_license).toBe('');
    expect(u.languages_spoken).toBe('');
  });

  it('migrates a v9 database to v10 by adding the 14 common-answers columns', () => {
    const v9db = new Database(':memory:');
    // Minimal v9 shape — users with the existing 20-ish profile columns, but
    // without any of the v10 availability/compensation/preferences fields.
    v9db.exec(`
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
        over_18 TEXT NOT NULL DEFAULT '',
        felony_conviction TEXT NOT NULL DEFAULT '',
        background_check_consent TEXT NOT NULL DEFAULT '',
        drug_test_consent TEXT NOT NULL DEFAULT '',
        highest_education TEXT NOT NULL DEFAULT '',
        desired_salary TEXT NOT NULL DEFAULT '',
        years_experience TEXT NOT NULL DEFAULT '',
        how_heard TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
      );
      CREATE TABLE schema_version (version INTEGER PRIMARY KEY);
      INSERT INTO schema_version (version) VALUES (9);
      INSERT INTO users (id, name, email, phone, desired_salary)
        VALUES (1, 'Existing', 'existing@x', '555-0100', '$80,000');
    `);

    runMigrations(v9db);

    const cols = v9db.prepare(`PRAGMA table_info(users)`).all() as Array<{ name: string }>;
    const names = cols.map(c => c.name);
    // All 14 new columns are now present.
    for (const col of [
      'start_date_flexibility', 'start_date_specific',
      'currently_employed', 'current_employer', 'notice_period',
      'work_mode_preference',
      'salary_min', 'salary_max', 'salary_type',
      'travel_willingness', 'availability_weekends', 'availability_evenings', 'overtime_willing',
      'has_drivers_license', 'languages_spoken',
    ]) {
      expect(names).toContain(col);
    }

    // Existing row keeps its old values; new columns default to ''.
    const row = v9db.prepare(`
      SELECT phone, desired_salary, start_date_flexibility, salary_min, has_drivers_license
      FROM users WHERE id = 1
    `).get() as any;
    expect(row.phone).toBe('555-0100');
    expect(row.desired_salary).toBe('$80,000');
    expect(row.start_date_flexibility).toBe('');
    expect(row.salary_min).toBe('');
    expect(row.has_drivers_license).toBe('');

    const ver = v9db.prepare('SELECT version FROM schema_version').get() as { version: number };
    expect(ver.version).toBe(11);
  });

  it('v10 migration is idempotent (re-running against a v10 DB does not throw)', () => {
    // beforeEach already put `db` at v10.
    expect(() => runMigrations(db)).not.toThrow();
    expect(() => runMigrations(db)).not.toThrow();
    const ver = db.prepare('SELECT version FROM schema_version').get() as { version: number };
    expect(ver.version).toBe(11);
  });
});

describe('qa_memory table (v11)', () => {
  it('is created on fresh migration', () => {
    const db = new Database(':memory:');
    runMigrations(db);
    const cols = db.prepare('PRAGMA table_info(qa_memory)').all() as Array<{ name: string; type: string }>;
    const names = cols.map(c => c.name).sort();
    expect(names).toEqual([
      'answer_text', 'company_domain', 'decision', 'field_type',
      'first_seen_at', 'id', 'last_used_at', 'question_hash',
      'question_text', 'use_count',
    ]);
  });

  it('has an index on question_hash', () => {
    const db = new Database(':memory:');
    runMigrations(db);
    const idx = db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='qa_memory'").all() as Array<{ name: string }>;
    expect(idx.map(i => i.name)).toContain('idx_qa_memory_hash');
  });

  it('is idempotent — re-running migrations does not error', () => {
    const db = new Database(':memory:');
    runMigrations(db);
    expect(() => runMigrations(db)).not.toThrow();
  });

  it('current version is 11 after migration', () => {
    const db = new Database(':memory:');
    runMigrations(db);
    const row = db.prepare('SELECT version FROM schema_version').get() as { version: number };
    expect(row.version).toBe(11);
  });
});
