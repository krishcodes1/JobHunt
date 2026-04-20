import type { Database } from 'better-sqlite3';

export interface SiteCredential {
  id: number;
  domain: string;
  email: string;
  created_at: number;
}

export class CredentialsRepo {
  constructor(private db: Database) {}

  upsert(domain: string, email: string): void {
    this.db
      .prepare(`INSERT INTO site_credentials (domain, email) VALUES (?, ?) ON CONFLICT(domain, email) DO NOTHING`)
      .run(domain.toLowerCase(), email.toLowerCase());
  }

  listByDomain(domain: string): SiteCredential[] {
    return this.db
      .prepare(`SELECT * FROM site_credentials WHERE domain = ? ORDER BY created_at DESC`)
      .all(domain.toLowerCase()) as SiteCredential[];
  }

  listAll(): SiteCredential[] {
    return this.db
      .prepare(`SELECT * FROM site_credentials ORDER BY domain, email`)
      .all() as SiteCredential[];
  }

  remove(domain: string, email: string): void {
    this.db
      .prepare(`DELETE FROM site_credentials WHERE domain = ? AND email = ?`)
      .run(domain.toLowerCase(), email.toLowerCase());
  }
}
