import type { Database } from 'better-sqlite3';
import { SCHEMA_SQL } from './schema';

const CURRENT_VERSION = 6;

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
  // v5 is reserved by Phase 1c (server refactor / upload ATS). Phase 3a
  // skips it — the bump here is a no-op so DBs that never saw v5 still land
  // on a consistent schema_version when Phase 3a ships first.
  5: () => {},
  6: (db) => {
    // Phase 3a — pipeline tracking. Three additive columns on `jobs`.
    // Existing rows inherit the `applied` default, which matches our one
    // automatic transition: set pipeline_state to 'applied' on first submit.
    // `pipeline_updated_at` stays nullable so jobs that never moved keep a
    // clear "never touched" signal for downstream UIs.
    const alters = [
      "ALTER TABLE jobs ADD COLUMN pipeline_state TEXT NOT NULL DEFAULT 'applied'",
      "ALTER TABLE jobs ADD COLUMN pipeline_notes TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE jobs ADD COLUMN pipeline_updated_at INTEGER",
    ];
    for (const stmt of alters) {
      try { db.exec(stmt); } catch (e: any) {
        if (!String(e.message).includes('duplicate column name')) throw e;
      }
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
