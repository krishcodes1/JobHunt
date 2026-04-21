import type { Database } from 'better-sqlite3';

export interface QaMemoryRow {
  id: number;
  question_hash: string;
  question_text: string;
  field_type: string;
  answer_text: string;
  decision: 'answer' | 'decline';
  company_domain: string | null;
  first_seen_at: number;
  last_used_at: number | null;
  use_count: number;
}

export interface QaMemoryUpsertInput {
  question_hash: string;
  question_text: string;
  field_type: string;
  answer_text: string;
  decision?: 'answer' | 'decline';
  company_domain?: string | null;
}

/**
 * Q&A memory repository. Stores one row per (normalized) question the user
 * has answered on a prior application. Keyed by `question_hash` for O(1)
 * exact-match lookup from the fill-form pipeline.
 */
export class QaMemoryRepo {
  constructor(private db: Database) {}

  upsert(input: QaMemoryUpsertInput): void {
    const existing = this.db.prepare(
      'SELECT id FROM qa_memory WHERE question_hash = ?'
    ).get(input.question_hash) as { id: number } | undefined;

    if (existing) {
      this.db.prepare(`
        UPDATE qa_memory
        SET question_text = ?,
            field_type = ?,
            answer_text = ?,
            decision = ?,
            company_domain = ?
        WHERE id = ?
      `).run(
        input.question_text,
        input.field_type,
        input.answer_text,
        input.decision ?? 'answer',
        input.company_domain ?? null,
        existing.id,
      );
    } else {
      this.db.prepare(`
        INSERT INTO qa_memory
          (question_hash, question_text, field_type, answer_text, decision, company_domain)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(
        input.question_hash,
        input.question_text,
        input.field_type,
        input.answer_text,
        input.decision ?? 'answer',
        input.company_domain ?? null,
      );
    }
  }

  /**
   * Recency-ordered load. Falls back to `first_seen_at` for rows that have
   * never been used (last_used_at IS NULL).
   */
  listRecent(limit: number): QaMemoryRow[] {
    return this.db.prepare(`
      SELECT id, question_hash, question_text, field_type, answer_text,
             decision, company_domain, first_seen_at, last_used_at, use_count
      FROM qa_memory
      ORDER BY COALESCE(last_used_at, first_seen_at) DESC, id DESC
      LIMIT ?
    `).all(limit) as QaMemoryRow[];
  }

  recordUse(questionHash: string): void {
    // Seconds-precision epoch timestamp, matching `first_seen_at`. The `max(..., first_seen_at + 1)`
    // clamp guarantees `last_used_at > first_seen_at` even when recordUse fires in the same wall-
    // clock second as the row was inserted — so recency ordering in `listRecent` is deterministic
    // under sub-second test runs.
    this.db.prepare(`
      UPDATE qa_memory
      SET use_count = use_count + 1,
          last_used_at = max(
            CAST(strftime('%s','now') AS INTEGER),
            first_seen_at + 1
          )
      WHERE question_hash = ?
    `).run(questionHash);
  }

  deleteByHash(questionHash: string): void {
    this.db.prepare('DELETE FROM qa_memory WHERE question_hash = ?').run(questionHash);
  }

  deleteAll(): void {
    this.db.prepare('DELETE FROM qa_memory').run();
  }
}
