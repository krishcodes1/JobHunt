import type { Database } from 'better-sqlite3';

export interface Application {
  id: number;
  job_id: number;
  resume_version_id: number;
  tailored_md: string;
  tailored_pdf_path: string | null;
  filled_fields_json: string | null;
  mode: 'review' | 'auto';
  outcome: string | null;
  submitted_at: number | null;
}

export interface NewApplication {
  job_id: number;
  resume_version_id: number;
  tailored_md: string;
  tailored_pdf_path: string;
  mode: 'review' | 'auto';
}

export class ApplicationsRepo {
  constructor(private db: Database) {}

  insert(a: NewApplication): number {
    const info = this.db
      .prepare(
        `INSERT INTO applications (job_id, resume_version_id, tailored_md, tailored_pdf_path, mode)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(a.job_id, a.resume_version_id, a.tailored_md, a.tailored_pdf_path, a.mode);
    return Number(info.lastInsertRowid);
  }

  getByJobId(job_id: number): Application | undefined {
    return this.db
      .prepare('SELECT * FROM applications WHERE job_id = ? ORDER BY id DESC LIMIT 1')
      .get(job_id) as Application | undefined;
  }
}
