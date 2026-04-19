import type { Database } from 'better-sqlite3';

export interface ResumeVersion {
  id: number;
  user_id: number;
  base_md: string;
  all_skills_md: string;
  created_at: number;
}

export class ResumesRepo {
  constructor(private db: Database) {}

  getLatestByUser(user_id: number): ResumeVersion | undefined {
    return this.db
      .prepare('SELECT * FROM resume_versions WHERE user_id = ? ORDER BY id DESC LIMIT 1')
      .get(user_id) as ResumeVersion | undefined;
  }

  save(user_id: number, base_md: string, all_skills_md: string): number {
    const info = this.db
      .prepare('INSERT INTO resume_versions (user_id, base_md, all_skills_md) VALUES (?, ?, ?)')
      .run(user_id, base_md, all_skills_md);
    return Number(info.lastInsertRowid);
  }
}
