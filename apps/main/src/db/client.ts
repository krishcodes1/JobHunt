import Database from 'better-sqlite3';
import { app } from 'electron';
import path from 'node:path';
import { runMigrations } from './migrate';

let instance: Database.Database | null = null;

export function getDb(): Database.Database {
  if (instance) return instance;
  const userData = app.getPath('userData');
  const dbPath = path.join(userData, 'jobhunt.sqlite');
  instance = new Database(dbPath);
  instance.pragma('journal_mode = WAL');
  instance.pragma('foreign_keys = ON');
  runMigrations(instance);
  return instance;
}
