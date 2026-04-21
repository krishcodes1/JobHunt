import type { Database } from 'better-sqlite3';
import { SCHEMA_SQL } from './schema';

const CURRENT_VERSION = 11;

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
  5: (db) => {
    // Phase 2a — job discovery. Adds `searches` + `search_matches` tables.
    const stmts = [
      `CREATE TABLE IF NOT EXISTS searches (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id),
        name TEXT NOT NULL,
        filters_json TEXT NOT NULL,
        created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
        last_run_at INTEGER
      )`,
      `CREATE TABLE IF NOT EXISTS search_matches (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        search_id INTEGER NOT NULL REFERENCES searches(id) ON DELETE CASCADE,
        ats TEXT NOT NULL,
        company_slug TEXT NOT NULL,
        external_id TEXT NOT NULL,
        job_id INTEGER NOT NULL REFERENCES jobs(id),
        matched_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
        UNIQUE(search_id, ats, company_slug, external_id)
      )`,
      `CREATE INDEX IF NOT EXISTS idx_search_matches_ext
        ON search_matches(ats, company_slug, external_id)`,
    ];
    for (const stmt of stmts) {
      try { db.exec(stmt); } catch (e: any) {
        if (!String(e.message).includes('already exists')) throw e;
      }
    }
  },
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
  7: (db) => {
    // Phase 4 — company research cache. One table keyed by (slug, signal).
    try {
      db.exec(`CREATE TABLE IF NOT EXISTS company_research_cache (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        company_slug TEXT NOT NULL,
        signal_type TEXT NOT NULL,
        data_json TEXT NOT NULL,
        fetched_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
        UNIQUE(company_slug, signal_type)
      )`);
    } catch (e: any) {
      if (!String(e.message).includes('already exists')) throw e;
    }
  },
  8: (db) => {
    // Phase 6a — cover letters. Adds `cover_letter_md` column to applications.
    try {
      db.exec("ALTER TABLE applications ADD COLUMN cover_letter_md TEXT");
    } catch (e: any) {
      if (!String(e.message).includes('duplicate column name')) throw e;
    }
  },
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
  10: (db) => {
    // Phase 6c — common job-application answers library. Expands the profile
    // with the most-commonly-asked fields on Greenhouse/Workday/Lever/Ashby
    // forms so Claude's fill-form step stops flagging them as sensitive/no_value.
    //
    // Categories: availability + start-date, current employment, work mode,
    // structured compensation, travel/shifts/overtime, driver's license, and
    // languages. All columns are nullable-default text to keep migration
    // idempotent — blanks mean "user didn't answer yet".
    const alters = [
      "ALTER TABLE users ADD COLUMN start_date_flexibility TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE users ADD COLUMN start_date_specific TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE users ADD COLUMN currently_employed TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE users ADD COLUMN current_employer TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE users ADD COLUMN notice_period TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE users ADD COLUMN work_mode_preference TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE users ADD COLUMN salary_min TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE users ADD COLUMN salary_max TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE users ADD COLUMN salary_type TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE users ADD COLUMN travel_willingness TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE users ADD COLUMN availability_weekends TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE users ADD COLUMN availability_evenings TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE users ADD COLUMN overtime_willing TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE users ADD COLUMN has_drivers_license TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE users ADD COLUMN languages_spoken TEXT NOT NULL DEFAULT ''",
    ];
    for (const stmt of alters) {
      try { db.exec(stmt); } catch (e: any) {
        if (!String(e.message).includes('duplicate column name')) throw e;
      }
    }
  },
  11: (db) => {
    // Phase 1b extension — Q&A Memory. Captures answers to novel screener
    // questions (those not covered by the user's profile) so subsequent
    // applications can autofill them via hash match or Claude fuzzy match.
    // See docs/superpowers/specs/2026-04-21-jobhunt-qa-memory.md.
    const stmts = [
      `CREATE TABLE IF NOT EXISTS qa_memory (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        question_hash TEXT NOT NULL,
        question_text TEXT NOT NULL,
        field_type TEXT NOT NULL,
        answer_text TEXT NOT NULL,
        decision TEXT NOT NULL DEFAULT 'answer',
        company_domain TEXT,
        first_seen_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
        last_used_at INTEGER,
        use_count INTEGER NOT NULL DEFAULT 0
      )`,
      `CREATE INDEX IF NOT EXISTS idx_qa_memory_hash ON qa_memory(question_hash)`,
      `CREATE INDEX IF NOT EXISTS idx_qa_memory_last_used ON qa_memory(last_used_at DESC)`,
    ];
    for (const stmt of stmts) {
      try { db.exec(stmt); } catch (e: any) {
        if (!String(e.message).includes('already exists')) throw e;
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
