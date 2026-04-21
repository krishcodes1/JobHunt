export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS users (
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
  start_date_flexibility TEXT NOT NULL DEFAULT '',
  start_date_specific TEXT NOT NULL DEFAULT '',
  currently_employed TEXT NOT NULL DEFAULT '',
  current_employer TEXT NOT NULL DEFAULT '',
  notice_period TEXT NOT NULL DEFAULT '',
  work_mode_preference TEXT NOT NULL DEFAULT '',
  salary_min TEXT NOT NULL DEFAULT '',
  salary_max TEXT NOT NULL DEFAULT '',
  salary_type TEXT NOT NULL DEFAULT '',
  travel_willingness TEXT NOT NULL DEFAULT '',
  availability_weekends TEXT NOT NULL DEFAULT '',
  availability_evenings TEXT NOT NULL DEFAULT '',
  overtime_willing TEXT NOT NULL DEFAULT '',
  has_drivers_license TEXT NOT NULL DEFAULT '',
  languages_spoken TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
);

CREATE TABLE IF NOT EXISTS resume_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  base_md TEXT NOT NULL,
  all_skills_md TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
);

CREATE TABLE IF NOT EXISTS jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  url TEXT NOT NULL,
  title TEXT,
  company TEXT,
  jd_text TEXT,
  source TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  pipeline_state TEXT NOT NULL DEFAULT 'applied',
  pipeline_notes TEXT NOT NULL DEFAULT '',
  pipeline_updated_at INTEGER,
  created_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
);

CREATE TABLE IF NOT EXISTS applications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id INTEGER NOT NULL REFERENCES jobs(id),
  resume_version_id INTEGER NOT NULL REFERENCES resume_versions(id),
  tailored_md TEXT NOT NULL,
  tailored_pdf_path TEXT,
  filled_fields_json TEXT,
  screenshot_path TEXT,
  apply_form_url TEXT,
  cover_letter_md TEXT,
  mode TEXT NOT NULL,
  outcome TEXT,
  submitted_at INTEGER
);

CREATE TABLE IF NOT EXISTS site_credentials (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  domain TEXT NOT NULL,
  email TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  UNIQUE(domain, email)
);

CREATE TABLE IF NOT EXISTS searches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  filters_json TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  last_run_at INTEGER
);

CREATE TABLE IF NOT EXISTS search_matches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  search_id INTEGER NOT NULL REFERENCES searches(id) ON DELETE CASCADE,
  ats TEXT NOT NULL,
  company_slug TEXT NOT NULL,
  external_id TEXT NOT NULL,
  job_id INTEGER NOT NULL REFERENCES jobs(id),
  matched_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  UNIQUE(search_id, ats, company_slug, external_id)
);

CREATE INDEX IF NOT EXISTS idx_search_matches_ext
  ON search_matches(ats, company_slug, external_id);

CREATE TABLE IF NOT EXISTS company_research_cache (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  company_slug TEXT NOT NULL,
  signal_type TEXT NOT NULL,
  data_json TEXT NOT NULL,
  fetched_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  UNIQUE(company_slug, signal_type)
);

CREATE TABLE IF NOT EXISTS job_interview_preps (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id INTEGER NOT NULL REFERENCES jobs(id),
  round_type TEXT NOT NULL,
  pack_md TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
);

CREATE INDEX IF NOT EXISTS idx_interview_preps_job ON job_interview_preps(job_id);

CREATE TABLE IF NOT EXISTS qa_memory (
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
);

CREATE INDEX IF NOT EXISTS idx_qa_memory_hash ON qa_memory(question_hash);
CREATE INDEX IF NOT EXISTS idx_qa_memory_last_used ON qa_memory(last_used_at DESC);

CREATE TABLE IF NOT EXISTS schema_version (version INTEGER PRIMARY KEY);
`;
