import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

export interface StoredCreds {
  [key: string]: { email: string; password: string };
}

/**
 * safeStorage-backed password vault, keyed by `${domain}|${email}`.
 * File lives in the Electron userData dir (or OS tmpdir in tests).
 * Passwords are encrypted at rest via Electron's safeStorage, which on
 * macOS uses the user's login keychain.
 */

function vaultPath(): string {
  if (process.env.JOBHUNT_VAULT_PATH) return process.env.JOBHUNT_VAULT_PATH;
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { app } = require('electron');
    if (app?.getPath) return path.join(app.getPath('userData'), 'credentials.enc');
  } catch { /* not in Electron */ }
  return path.join(os.tmpdir(), 'jobhunt-test-credentials.enc');
}

function safeStorage() {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return require('electron').safeStorage ?? null;
  } catch { return null; }
}

export async function isAvailable(): Promise<boolean> {
  const ss = safeStorage();
  return !!(ss && ss.isEncryptionAvailable && ss.isEncryptionAvailable());
}

export async function loadAll(): Promise<StoredCreds> {
  const ss = safeStorage();
  if (!ss) return {};
  try {
    const buf = await fs.readFile(vaultPath());
    if (!buf.length) return {};
    const clear = ss.decryptString(buf);
    return JSON.parse(clear) as StoredCreds;
  } catch {
    return {};
  }
}

export async function saveAll(all: StoredCreds): Promise<void> {
  const ss = safeStorage();
  if (!ss) throw new Error('safeStorage not available on this platform');
  const buf = ss.encryptString(JSON.stringify(all));
  await fs.mkdir(path.dirname(vaultPath()), { recursive: true });
  await fs.writeFile(vaultPath(), buf);
}

export function key(domain: string, email: string): string {
  return `${domain.toLowerCase()}|${email.toLowerCase()}`;
}

export async function put(domain: string, email: string, password: string): Promise<void> {
  const all = await loadAll();
  all[key(domain, email)] = { email, password };
  await saveAll(all);
}

export async function get(domain: string, email: string): Promise<{ email: string; password: string } | null> {
  const all = await loadAll();
  return all[key(domain, email)] ?? null;
}

export async function getFirstByDomain(domain: string): Promise<{ email: string; password: string } | null> {
  const all = await loadAll();
  const prefix = `${domain.toLowerCase()}|`;
  for (const k of Object.keys(all)) {
    if (k.startsWith(prefix)) return all[k] ?? null;
  }
  return null;
}

export async function remove(domain: string, email: string): Promise<void> {
  const all = await loadAll();
  delete all[key(domain, email)];
  await saveAll(all);
}
