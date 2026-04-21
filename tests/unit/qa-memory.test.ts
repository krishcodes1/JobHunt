import { describe, it, expect, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import { runMigrations } from '../../apps/main/src/db/migrate';
import { QaMemoryRepo } from '../../apps/main/src/db/repositories/qa-memory';
import { hashQuestion } from '../../apps/main/src/flows/qa-memory-normalize';

describe('QaMemoryRepo', () => {
  let db: Database.Database;
  let repo: QaMemoryRepo;

  beforeEach(() => {
    db = new Database(':memory:');
    runMigrations(db);
    repo = new QaMemoryRepo(db);
  });

  it('upsert inserts a new row with defaults', () => {
    repo.upsert({
      question_hash: hashQuestion('Are you 18+?'),
      question_text: 'Are you 18+?',
      field_type: 'radio',
      answer_text: 'Yes',
    });
    const rows = repo.listRecent(10);
    expect(rows).toHaveLength(1);
    expect(rows[0].answer_text).toBe('Yes');
    expect(rows[0].decision).toBe('answer');
    expect(rows[0].use_count).toBe(0);
    expect(rows[0].last_used_at).toBeNull();
    expect(typeof rows[0].first_seen_at).toBe('number');
  });

  it('upsert on duplicate hash overwrites answer_text (latest-wins)', () => {
    const hash = hashQuestion('Are you 18+?');
    repo.upsert({ question_hash: hash, question_text: 'Are you 18+?', field_type: 'radio', answer_text: 'Yes' });
    repo.upsert({ question_hash: hash, question_text: 'Are you 18+?', field_type: 'radio', answer_text: 'No' });
    const rows = repo.listRecent(10);
    expect(rows).toHaveLength(1);
    expect(rows[0].answer_text).toBe('No');
  });

  it('listRecent orders by last_used_at DESC, falling back to first_seen_at', () => {
    repo.upsert({ question_hash: 'h1', question_text: 'Q1', field_type: 'text', answer_text: 'A1' });
    repo.upsert({ question_hash: 'h2', question_text: 'Q2', field_type: 'text', answer_text: 'A2' });
    repo.recordUse('h1');
    const rows = repo.listRecent(10);
    expect(rows[0].question_hash).toBe('h1');
    expect(rows[1].question_hash).toBe('h2');
  });

  it('listRecent respects limit', () => {
    for (let i = 0; i < 5; i++) {
      repo.upsert({ question_hash: `h${i}`, question_text: `Q${i}`, field_type: 'text', answer_text: `A${i}` });
    }
    expect(repo.listRecent(3)).toHaveLength(3);
  });

  it('recordUse increments use_count and updates last_used_at', () => {
    repo.upsert({ question_hash: 'h1', question_text: 'Q', field_type: 'text', answer_text: 'A' });
    repo.recordUse('h1');
    repo.recordUse('h1');
    const rows = repo.listRecent(10);
    expect(rows[0].use_count).toBe(2);
    expect(rows[0].last_used_at).not.toBeNull();
  });

  it('recordUse on unknown hash is a no-op', () => {
    expect(() => repo.recordUse('nonexistent')).not.toThrow();
  });

  it('deleteByHash removes the row', () => {
    repo.upsert({ question_hash: 'h1', question_text: 'Q', field_type: 'text', answer_text: 'A' });
    repo.deleteByHash('h1');
    expect(repo.listRecent(10)).toHaveLength(0);
  });

  it('deleteAll empties the table', () => {
    for (let i = 0; i < 3; i++) {
      repo.upsert({ question_hash: `h${i}`, question_text: 'Q', field_type: 'text', answer_text: 'A' });
    }
    repo.deleteAll();
    expect(repo.listRecent(10)).toHaveLength(0);
  });
});
