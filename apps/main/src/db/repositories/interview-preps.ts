import type { Database } from 'better-sqlite3';

export type RoundType = 'behavioral' | 'technical' | 'onsite';

export interface InterviewPrep {
  id: number;
  job_id: number;
  round_type: RoundType;
  /**
   * Storage format: JSON-serialized `PrepPack` (see
   * `agent/tools/prep-for-interview.ts`). We store the structured JSON
   * rather than rendered Markdown so the UI can re-render sections
   * independently, support future filtering, and tweak presentation
   * without re-running Claude. Markdown is derived at display / print
   * time.
   */
  pack_md: string;
  created_at: number;
}

export interface NewInterviewPrep {
  job_id: number;
  round_type: RoundType;
  pack_md: string;
}

export class InterviewPrepsRepo {
  constructor(private db: Database) {}

  create(prep: NewInterviewPrep): number {
    const info = this.db
      .prepare(
        `INSERT INTO job_interview_preps (job_id, round_type, pack_md) VALUES (?, ?, ?)`,
      )
      .run(prep.job_id, prep.round_type, prep.pack_md);
    return Number(info.lastInsertRowid);
  }

  getById(id: number): InterviewPrep | undefined {
    return this.db
      .prepare('SELECT * FROM job_interview_preps WHERE id = ?')
      .get(id) as InterviewPrep | undefined;
  }

  /** Returns most-recent first so the UI's default view is the latest pack. */
  listByJob(job_id: number): InterviewPrep[] {
    return this.db
      .prepare(
        'SELECT * FROM job_interview_preps WHERE job_id = ? ORDER BY created_at DESC, id DESC',
      )
      .all(job_id) as InterviewPrep[];
  }

  /** Latest prep for a specific round — used when the user toggles the round-type switcher. */
  latestForRound(job_id: number, round_type: RoundType): InterviewPrep | undefined {
    return this.db
      .prepare(
        `SELECT * FROM job_interview_preps
         WHERE job_id = ? AND round_type = ?
         ORDER BY created_at DESC, id DESC
         LIMIT 1`,
      )
      .get(job_id, round_type) as InterviewPrep | undefined;
  }
}
