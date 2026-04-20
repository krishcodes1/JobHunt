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
  created_at: number;
}

export type ProfileUpdate = Partial<Pick<UserProfile,
  'phone' | 'location' | 'linkedin_url' | 'github_url' | 'portfolio_url' |
  'work_auth_status' | 'needs_sponsorship' | 'preferred_start' |
  'willing_to_relocate' | 'pronouns'
>>;

const UPDATABLE: (keyof ProfileUpdate)[] = [
  'phone', 'location', 'linkedin_url', 'github_url', 'portfolio_url',
  'work_auth_status', 'needs_sponsorship', 'preferred_start',
  'willing_to_relocate', 'pronouns',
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
