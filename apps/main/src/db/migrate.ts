import type { Database } from 'better-sqlite3';
import { SCHEMA_SQL } from './schema';

const CURRENT_VERSION = 1;

export function runMigrations(db: Database): void {
  db.exec(SCHEMA_SQL);
  const row = db.prepare('SELECT version FROM schema_version').get() as { version: number } | undefined;
  if (!row) {
    db.prepare('INSERT INTO schema_version (version) VALUES (?)').run(CURRENT_VERSION);
  } else if (row.version < CURRENT_VERSION) {
    db.prepare('UPDATE schema_version SET version = ?').run(CURRENT_VERSION);
  }
}
