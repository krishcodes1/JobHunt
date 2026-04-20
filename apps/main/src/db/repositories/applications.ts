import type { Database } from 'better-sqlite3';

export interface Application {
  id: number;
  job_id: number;
  resume_version_id: number;
  tailored_md: string;
  tailored_pdf_path: string | null;
  filled_fields_json: string | null;
  screenshot_path: string | null;
  apply_form_url: string | null;
  cover_letter_md: string | null;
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

  getById(id: number): Application | undefined {
    return this.db.prepare('SELECT * FROM applications WHERE id = ?').get(id) as Application | undefined;
  }

  getByJobId(job_id: number): Application | undefined {
    return this.db
      .prepare('SELECT * FROM applications WHERE job_id = ? ORDER BY id DESC LIMIT 1')
      .get(job_id) as Application | undefined;
  }

  updateApplyArtifacts(id: number, patch: { filled_fields_json?: string; screenshot_path?: string; apply_form_url?: string }): void {
    const sets: string[] = [];
    const vals: any[] = [];
    if (patch.filled_fields_json !== undefined) { sets.push('filled_fields_json = ?'); vals.push(patch.filled_fields_json); }
    if (patch.screenshot_path !== undefined)    { sets.push('screenshot_path = ?');    vals.push(patch.screenshot_path); }
    if (patch.apply_form_url !== undefined)     { sets.push('apply_form_url = ?');     vals.push(patch.apply_form_url); }
    if (!sets.length) return;
    this.db.prepare(`UPDATE applications SET ${sets.join(', ')} WHERE id = ?`).run(...vals, id);
  }

  markSubmitted(id: number, outcome: string): void {
    this.db.prepare(
      `UPDATE applications SET outcome = ?, submitted_at = strftime('%s','now') WHERE id = ?`
    ).run(outcome, id);
  }

  updateCoverLetter(id: number, md: string): void {
    this.db.prepare(
      `UPDATE applications SET cover_letter_md = ? WHERE id = ?`
    ).run(md, id);
  }
}
