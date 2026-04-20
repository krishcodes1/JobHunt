import { describe, it, expect, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import { runMigrations } from '../../apps/main/src/db/migrate';
import { UsersRepo } from '../../apps/main/src/db/repositories/users';

describe('UsersRepo', () => {
  let db: Database.Database;
  beforeEach(() => {
    db = new Database(':memory:');
    runMigrations(db);
    db.prepare(`INSERT INTO users (id, name, email) VALUES (1, 'Kris', 'kris@x')`).run();
  });

  it('returns profile with empty-string defaults for a fresh user', () => {
    const repo = new UsersRepo(db);
    const u = repo.getById(1);
    expect(u?.email).toBe('kris@x');
    expect(u?.phone).toBe('');
    expect(u?.linkedin_url).toBe('');
    expect(u?.work_auth_status).toBe('');
  });

  it('saves partial profile updates without touching untouched fields', () => {
    const repo = new UsersRepo(db);
    repo.updateProfile(1, { phone: '555-0100', linkedin_url: 'https://linkedin.com/in/kris' });
    const u = repo.getById(1);
    expect(u?.phone).toBe('555-0100');
    expect(u?.linkedin_url).toBe('https://linkedin.com/in/kris');
    expect(u?.github_url).toBe('');
    expect(u?.name).toBe('Kris'); // non-updatable still intact
  });

  it('returns undefined for an unknown user id', () => {
    const repo = new UsersRepo(db);
    expect(repo.getById(999)).toBeUndefined();
  });

  it('no-ops on an empty patch', () => {
    const repo = new UsersRepo(db);
    expect(() => repo.updateProfile(1, {})).not.toThrow();
    const u = repo.getById(1);
    expect(u?.phone).toBe(''); // unchanged
  });

  it('allows updating name and email', () => {
    const repo = new UsersRepo(db);
    repo.updateProfile(1, { name: 'Kris Shroff', email: 'kris@example.com' });
    const u = repo.getById(1);
    expect(u?.name).toBe('Kris Shroff');
    expect(u?.email).toBe('kris@example.com');
  });

  it('saves standard-question values', () => {
    const repo = new UsersRepo(db);
    repo.updateProfile(1, {
      over_18: 'yes',
      felony_conviction: 'no',
      background_check_consent: 'yes',
      highest_education: 'bachelors',
    });
    const u = repo.getById(1);
    expect(u?.over_18).toBe('yes');
    expect(u?.felony_conviction).toBe('no');
    expect(u?.highest_education).toBe('bachelors');
  });
});
