import type { Database } from 'better-sqlite3';

export interface UserProfile {
  id: number;
  name: string;
  email: string;
  phone: string;
  location: string;
  linkedin_url: string;
  github_url: string;
  portfolio_url: string;
  work_auth_status: string;
  needs_sponsorship: string;
  preferred_start: string;
  willing_to_relocate: string;
  pronouns: string;
  over_18: string;
  felony_conviction: string;
  background_check_consent: string;
  drug_test_consent: string;
  highest_education: string;
  desired_salary: string;
  years_experience: string;
  how_heard: string;
  // v10 — common job-application answers.
  // 'immediate' | 'two_weeks' | 'one_month' | 'two_months' | 'specific_date' | ''
  start_date_flexibility: string;
  // ISO date (YYYY-MM-DD) when flexibility === 'specific_date', else ''.
  start_date_specific: string;
  // 'yes' | 'no' | ''
  currently_employed: string;
  current_employer: string;
  // Free text, e.g. '2 weeks', 'none', '30 days'.
  notice_period: string;
  // 'remote' | 'hybrid' | 'onsite' | 'flexible' | ''
  work_mode_preference: string;
  salary_min: string;
  salary_max: string;
  // 'annual' | 'hourly' | 'either' | ''
  salary_type: string;
  // 'none' | 'up_to_25' | 'up_to_50' | 'up_to_75' | 'extensive' | ''
  travel_willingness: string;
  // 'yes' | 'no' | 'flexible' | ''
  availability_weekends: string;
  availability_evenings: string;
  // 'yes' | 'no' | 'occasional' | ''
  overtime_willing: string;
  // 'yes' | 'no' | ''
  has_drivers_license: string;
  // Free text, e.g. 'English (native), Spanish (conversational)'.
  languages_spoken: string;
  created_at: number;
}

export type ProfileUpdate = Partial<Pick<UserProfile,
  'name' | 'email' |
  'phone' | 'location' | 'linkedin_url' | 'github_url' | 'portfolio_url' |
  'work_auth_status' | 'needs_sponsorship' | 'preferred_start' |
  'willing_to_relocate' | 'pronouns' |
  'over_18' | 'felony_conviction' | 'background_check_consent' |
  'drug_test_consent' | 'highest_education' | 'desired_salary' |
  'years_experience' | 'how_heard' |
  // v10
  'start_date_flexibility' | 'start_date_specific' |
  'currently_employed' | 'current_employer' | 'notice_period' |
  'work_mode_preference' |
  'salary_min' | 'salary_max' | 'salary_type' |
  'travel_willingness' | 'availability_weekends' | 'availability_evenings' | 'overtime_willing' |
  'has_drivers_license' | 'languages_spoken'
>>;

const UPDATABLE: (keyof ProfileUpdate)[] = [
  'name', 'email',
  'phone', 'location', 'linkedin_url', 'github_url', 'portfolio_url',
  'work_auth_status', 'needs_sponsorship', 'preferred_start',
  'willing_to_relocate', 'pronouns',
  'over_18', 'felony_conviction', 'background_check_consent',
  'drug_test_consent', 'highest_education', 'desired_salary',
  'years_experience', 'how_heard',
  // v10
  'start_date_flexibility', 'start_date_specific',
  'currently_employed', 'current_employer', 'notice_period',
  'work_mode_preference',
  'salary_min', 'salary_max', 'salary_type',
  'travel_willingness', 'availability_weekends', 'availability_evenings', 'overtime_willing',
  'has_drivers_license', 'languages_spoken',
];

export class UsersRepo {
  constructor(private db: Database) {}

  getById(id: number): UserProfile | undefined {
    return this.db.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserProfile | undefined;
  }

  updateProfile(id: number, patch: ProfileUpdate): void {
    const keys = UPDATABLE.filter(k => patch[k] !== undefined);
    if (keys.length === 0) return;
    const set = keys.map(k => `${k} = ?`).join(', ');
    const values = keys.map(k => patch[k] as string);
    this.db.prepare(`UPDATE users SET ${set} WHERE id = ?`).run(...values, id);
  }
}
