import type { Page } from 'playwright';
import type { Database } from 'better-sqlite3';
import type { Classification } from '../agent/tools/classify-page';
import * as vault from '../credentials/vault';
import { CredentialsRepo } from '../credentials/repo';
import { waitFor } from './pause-registry';

export interface HandleLoginParams {
  db: Database;
  page: Page;
  classification: Classification;
  application_id: number;
  domain: string;
  emitProgress: (stage: string, message: string, extras?: Record<string, unknown>) => void;
}

export async function handleLogin(params: HandleLoginParams): Promise<void> {
  const { db, page, classification: c, application_id, domain, emitProgress } = params;

  // 1) Try stored creds
  const stored = await vault.getFirstByDomain(domain).catch(() => null);
  if (stored) {
    try {
      if (c.fields.email_selector)    await page.fill(c.fields.email_selector, stored.email);
      if (c.fields.password_selector) await page.fill(c.fields.password_selector, stored.password);
      if (c.fields.submit_selector) {
        const nav = page.waitForNavigation({ timeout: 20_000 }).catch(() => null);
        await page.click(c.fields.submit_selector);
        await nav;
      }
      return;
    } catch (err) {
      console.error('[login] stored-cred attempt failed, falling through to prompt', err);
    }
  }

  // 2) Prompt the user
  emitProgress('needs_login', `Sign in to ${domain}`, { domain, email_hint: stored?.email ?? null });
  const creds = await waitFor<{ email: string; password: string; remember: boolean }>(application_id, 'login');

  if (c.fields.email_selector)    await page.fill(c.fields.email_selector, creds.email).catch(() => {});
  if (c.fields.password_selector) await page.fill(c.fields.password_selector, creds.password).catch(() => {});
  if (c.fields.submit_selector) {
    const nav = page.waitForNavigation({ timeout: 20_000 }).catch(() => null);
    await page.click(c.fields.submit_selector);
    await nav;
  }

  if (creds.remember) {
    try {
      await vault.put(domain, creds.email, creds.password);
      new CredentialsRepo(db).upsert(domain, creds.email);
      emitProgress('account_saved', `Saved credentials for ${domain}`, { domain, email: creds.email });
    } catch (err) {
      console.error('[login] saving credentials failed (safeStorage unavailable?)', err);
    }
  }
}
