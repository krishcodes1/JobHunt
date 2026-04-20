import type { Database } from 'better-sqlite3';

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
    return this.db.prepare('SELECT * FROM jobs WHERE id = ?').get(id) as Job | undefined;
  }

  listByUser(user_id: number): Job[] {
    return this.db
      .prepare('SELECT * FROM jobs WHERE user_id = ? ORDER BY created_at DESC')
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
}
