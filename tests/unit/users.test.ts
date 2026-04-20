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

  // v10 — availability + compensation + preferences. Every new column the
  // repo now whitelists must round-trip cleanly, or fill-form won't see it.
  it('returns v10 columns with empty-string defaults for a fresh user', () => {
    const repo = new UsersRepo(db);
    const u = repo.getById(1);
    expect(u?.start_date_flexibility).toBe('');
    expect(u?.start_date_specific).toBe('');
    expect(u?.currently_employed).toBe('');
    expect(u?.current_employer).toBe('');
    expect(u?.notice_period).toBe('');
    expect(u?.work_mode_preference).toBe('');
    expect(u?.salary_min).toBe('');
    expect(u?.salary_max).toBe('');
    expect(u?.salary_type).toBe('');
    expect(u?.travel_willingness).toBe('');
    expect(u?.availability_weekends).toBe('');
    expect(u?.availability_evenings).toBe('');
    expect(u?.overtime_willing).toBe('');
    expect(u?.has_drivers_license).toBe('');
    expect(u?.languages_spoken).toBe('');
  });

  it('saves availability + start-date values', () => {
    const repo = new UsersRepo(db);
    repo.updateProfile(1, {
      start_date_flexibility: 'specific_date',
      start_date_specific: '2026-06-15',
      currently_employed: 'yes',
      current_employer: 'Acme Corp',
      notice_period: '2 weeks',
      availability_weekends: 'flexible',
      availability_evenings: 'yes',
      overtime_willing: 'occasional',
      travel_willingness: 'up_to_25',
    });
    const u = repo.getById(1);
    expect(u?.start_date_flexibility).toBe('specific_date');
    expect(u?.start_date_specific).toBe('2026-06-15');
    expect(u?.currently_employed).toBe('yes');
    expect(u?.current_employer).toBe('Acme Corp');
    expect(u?.notice_period).toBe('2 weeks');
    expect(u?.availability_weekends).toBe('flexible');
    expect(u?.availability_evenings).toBe('yes');
    expect(u?.overtime_willing).toBe('occasional');
    expect(u?.travel_willingness).toBe('up_to_25');
  });

  it('saves compensation + work-mode values', () => {
    const repo = new UsersRepo(db);
    repo.updateProfile(1, {
      work_mode_preference: 'hybrid',
      salary_min: '$80,000',
      salary_max: '$110,000',
      salary_type: 'annual',
    });
    const u = repo.getById(1);
    expect(u?.work_mode_preference).toBe('hybrid');
    expect(u?.salary_min).toBe('$80,000');
    expect(u?.salary_max).toBe('$110,000');
    expect(u?.salary_type).toBe('annual');
  });

  it('saves driver-license + languages values', () => {
    const repo = new UsersRepo(db);
    repo.updateProfile(1, {
      has_drivers_license: 'yes',
      languages_spoken: 'English (native), Spanish (conversational)',
    });
    const u = repo.getById(1);
    expect(u?.has_drivers_license).toBe('yes');
    expect(u?.languages_spoken).toBe('English (native), Spanish (conversational)');
  });
});
