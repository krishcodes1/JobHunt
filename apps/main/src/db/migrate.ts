import type { Database } from 'better-sqlite3';
import { SCHEMA_SQL } from './schema';

const CURRENT_VERSION = 9;

const MIGRATIONS: Record<number, (db: Database) => void> = {
  2: (db) => {
    const alters = [
      "ALTER TABLE users ADD COLUMN phone TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE users ADD COLUMN location TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE users ADD COLUMN linkedin_url TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE users ADD COLUMN github_url TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE users ADD COLUMN portfolio_url TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE users ADD COLUMN work_auth_status TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE users ADD COLUMN needs_sponsorship TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE users ADD COLUMN preferred_start TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE users ADD COLUMN willing_to_relocate TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE users ADD COLUMN pronouns TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE applications ADD COLUMN screenshot_path TEXT",
      "ALTER TABLE applications ADD COLUMN apply_form_url TEXT",
    ];
    for (const stmt of alters) {
      try { db.exec(stmt); } catch (e: any) {
        // Idempotent on repeated runs
        if (!String(e.message).includes('duplicate column name')) throw e;
      }
    }
  },
  3: (db) => {
    const alters = [
      "ALTER TABLE users ADD COLUMN over_18 TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE users ADD COLUMN felony_conviction TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE users ADD COLUMN background_check_consent TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE users ADD COLUMN drug_test_consent TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE users ADD COLUMN highest_education TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE users ADD COLUMN desired_salary TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE users ADD COLUMN years_experience TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE users ADD COLUMN how_heard TEXT NOT NULL DEFAULT ''",
    ];
    for (const stmt of alters) {
      try { db.exec(stmt); } catch (e: any) {
        if (!String(e.message).includes('duplicate column name')) throw e;
      }
    }
  },
  4: (db) => {
    try {
      db.exec(`CREATE TABLE IF NOT EXISTS site_credentials (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        domain TEXT NOT NULL,
        email TEXT NOT NULL,
        created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
        UNIQUE(domain, email)
      )`);
    } catch (e: any) {
      if (!String(e.message).includes('already exists')) throw e;
    }
  },
  // v5..v8 are owned by sibling phases (Phase 2a/b, Phase 3a, Phase 6a etc.)
  // and may or may not be merged ahead of v9. We ship v9 defensively so that
  // even if the gaps aren't filled we still land cleanly; sibling phases'
  // MIGRATIONS[5..8] handlers will run via this same registry when present.
  9: (db) => {
    // Phase 6b: interview prep packs, one row per (job, round) generation.
    try {
      db.exec(`CREATE TABLE IF NOT EXISTS job_interview_preps (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        job_id INTEGER NOT NULL REFERENCES jobs(id),
        round_type TEXT NOT NULL,
        pack_md TEXT NOT NULL,
        created_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
      )`);
    } catch (e: any) {
      if (!String(e.message).includes('already exists')) throw e;
    }
    try {
      db.exec(`CREATE INDEX IF NOT EXISTS idx_interview_preps_job ON job_interview_preps(job_id)`);
    } catch (e: any) {
      if (!String(e.message).includes('already exists')) throw e;
    }
  },
};

export function runMigrations(db: Database): void {
  // Always run SCHEMA_SQL so CREATE TABLE IF NOT EXISTS is applied on fresh DBs.
  db.exec(SCHEMA_SQL);
  const row = db.prepare('SELECT version FROM schema_version').get() as { version: number } | undefined;
  const current = row?.version ?? 0;
  if (current === 0) {
    db.prepare('INSERT INTO schema_version (version) VALUES (?)').run(CURRENT_VERSION);
    return;
  }
  for (let v = current + 1; v <= CURRENT_VERSION; v++) {
    MIGRATIONS[v]?.(db);
  }
  if (current < CURRENT_VERSION) {
    db.prepare('UPDATE schema_version SET version = ?').run(CURRENT_VERSION);
  }
}
