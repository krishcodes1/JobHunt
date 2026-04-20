import type { Page } from 'playwright';
import type { Database } from 'better-sqlite3';
import crypto from 'node:crypto';
import type { Classification } from '../agent/tools/classify-page';
import * as vault from '../credentials/vault';
import { CredentialsRepo } from '../credentials/repo';
import { waitFor } from './pause-registry';

export function generatePassword(length = 24): string {
  const alphabet = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789!@#$%^&*';
  const buf = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i++) {
    const byte = buf[i] ?? 0;
    out += alphabet[byte % alphabet.length];
  }
  return out;
}

export interface HandleSignupParams {
  db: Database;
  page: Page;
  classification: Classification;
  application_id: number;
  domain: string;
  profileEmail: string;
  emitProgress: (stage: string, message: string, extras?: Record<string, unknown>) => void;
}

export async function handleSignup(params: HandleSignupParams): Promise<void> {
  const { db, page, classification: c, application_id, domain, profileEmail, emitProgress } = params;

  const suggestedPassword = generatePassword();
  emitProgress('needs_signup', `Create an account on ${domain}`, {
    domain,
    suggested_password: suggestedPassword,
    email: profileEmail,
  });
  const creds = await waitFor<{ email: string; password: string }>(application_id, 'signup');

  if (c.fields.email_selector)             await page.fill(c.fields.email_selector, creds.email).catch(() => {});
  if (c.fields.password_selector)          await page.fill(c.fields.password_selector, creds.password).catch(() => {});
  if (c.fields.confirm_password_selector)  await page.fill(c.fields.confirm_password_selector, creds.password).catch(() => {});
  if (c.fields.submit_selector) {
    const nav = page.waitForNavigation({ timeout: 20_000 }).catch(() => null);
    await page.click(c.fields.submit_selector);
    await nav;
  }

  try {
    await vault.put(domain, creds.email, creds.password);
    new CredentialsRepo(db).upsert(domain, creds.email);
    emitProgress('account_saved', `Saved new credentials for ${domain}`, { domain, email: creds.email });
  } catch (err) {
    console.error('[signup] saving credentials failed', err);
  }
}
