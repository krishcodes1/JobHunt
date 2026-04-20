import type { Database } from 'better-sqlite3';
import { assertPipelineState, DEFAULT_PIPELINE_STATE, type PipelineState } from '../../pipeline/states';

export type JobStatus = 'queued' | 'extracted' | 'tailored' | 'rendered' | 'ready_to_submit' | 'submitted' | 'blocked' | 'failed';
export type JobSource = 'paste' | 'extension' | 'search';

export interface Job {
  id: number;
  user_id: number;
  url: string;
  title: string | null;
  company: string | null;
  jd_text: string | null;
  source: JobSource;
  status: JobStatus;
  pipeline_state: PipelineState;
  pipeline_notes: string;
  pipeline_updated_at: number | null;
  created_at: number;
}

export interface NewJob {
  user_id: number;
  url: string;
  source: JobSource;
}

export interface NewJobWithDetails {
  user_id: number;
  url: string;
  source: JobSource;
  title: string | null;
  company: string | null;
  jd_text: string | null;
}

// Explicit column list for SELECTs so new columns land in a predictable order
// and so list queries don't accidentally depend on SELECT * ordering.
const JOB_COLUMNS =
  'id, user_id, url, title, company, jd_text, source, status, ' +
  'pipeline_state, pipeline_notes, pipeline_updated_at, created_at';

export class JobsRepo {
  constructor(private db: Database) {}

  insert(job: NewJob): number {
    const info = this.db
      .prepare(`INSERT INTO jobs (user_id, url, source) VALUES (?, ?, ?)`)
      .run(job.user_id, job.url, job.source);
    return Number(info.lastInsertRowid);
  }

  /**
   * Insert a job whose title/company/jd_text are known upfront (e.g. from an ATS list call).
   * Initial status is 'queued' — identical to paste/extension until the user clicks Apply.
   */
  insertFull(job: NewJobWithDetails): number {
    const info = this.db
      .prepare(
        `INSERT INTO jobs (user_id, url, source, title, company, jd_text)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(job.user_id, job.url, job.source, job.title, job.company, job.jd_text);
    return Number(info.lastInsertRowid);
  }

  getById(id: number): Job | undefined {
    return this.db
      .prepare(`SELECT ${JOB_COLUMNS} FROM jobs WHERE id = ?`)
      .get(id) as Job | undefined;
  }

  listByUser(user_id: number): Job[] {
    return this.db
      .prepare(`SELECT ${JOB_COLUMNS} FROM jobs WHERE user_id = ? ORDER BY created_at DESC`)
      .all(user_id) as Job[];
  }

  updateStatus(id: number, status: JobStatus): void {
    this.db.prepare('UPDATE jobs SET status = ? WHERE id = ?').run(status, id);
  }

  updateExtracted(id: number, fields: { title: string; company: string; jd_text: string }): void {
    this.db
      .prepare('UPDATE jobs SET title = ?, company = ?, jd_text = ?, status = ? WHERE id = ?')
      .run(fields.title, fields.company, fields.jd_text, 'extracted', id);
  }

  /**
   * Persist a user-driven pipeline change. Writes state + notes atomically
   * and bumps `pipeline_updated_at` to the current epoch seconds so the UI
   * can sort by "most recently touched" even when we don't have a history
   * table yet.
   *
   * Validates the state at the boundary — bad input throws before it hits
   * the DB, so schema's NOT NULL + advisory type union stay in sync.
   */
  updatePipeline(id: number, patch: { state: PipelineState; notes: string }): void {
    const state = assertPipelineState(patch.state);
    const notes = patch.notes ?? '';
    this.db
      .prepare(
        `UPDATE jobs
           SET pipeline_state = ?,
               pipeline_notes = ?,
               pipeline_updated_at = strftime('%s','now')
           WHERE id = ?`,
      )
      .run(state, notes, id);
  }
}

/** Re-export so callers (IPC, UI) don't have to import from two places. */
export { DEFAULT_PIPELINE_STATE };
export type { PipelineState };
