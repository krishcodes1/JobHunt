import { describe, it, expect, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import { runMigrations } from '../../apps/main/src/db/migrate';
import { JobsRepo } from '../../apps/main/src/db/repositories/jobs';

describe('db schema + jobs repo', () => {
  let db: Database.Database;
  beforeEach(() => {
    db = new Database(':memory:');
    // Match production behavior: client.ts enables FKs.
    db.pragma('foreign_keys = ON');
    runMigrations(db);
    // Seed a user so jobs FK to users(id) is satisfied.
    db.prepare("INSERT INTO users (id, name, email) VALUES (1, 'Test', 't@t')").run();
  });

  it('inserts a job and retrieves it by id', () => {
    const repo = new JobsRepo(db);
    const id = repo.insert({ user_id: 1, url: 'https://boards.greenhouse.io/foo/jobs/1', source: 'paste' });
    const job = repo.getById(id);
    expect(job?.url).toBe('https://boards.greenhouse.io/foo/jobs/1');
    expect(job?.status).toBe('queued');
  });

  it('updates job status', () => {
    const repo = new JobsRepo(db);
    const id = repo.insert({ user_id: 1, url: 'https://x.com', source: 'paste' });
    repo.updateStatus(id, 'extracted');
    expect(repo.getById(id)?.status).toBe('extracted');
  });
});
