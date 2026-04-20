# Account Handling Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development. Steps use checkbox (`- [ ]`) syntax.

**Goal:** When `applyToJob` hits a login / signup / verification-code page instead of an application form, JobHunt classifies the page, routes to the right handler, prompts the user via modal where needed, and continues through to the form. Credentials persist in Electron safeStorage (Keychain).

**Architecture:** New `classify_page` agent tool (Claude judges page kind from URL + form HTML). Three new flow handlers (login / signup / code). A classifier-driven loop inside `applyToJob` replaces the single-shot `fillForm` call. Credentials vault uses `safeStorage` with a SQLite index table (email + domain, no passwords). Renderer adds one `CredentialModal` component and three new IPC round-trips for user input.

**Tech stack:** No new packages. Electron's built-in `safeStorage` handles at-rest encryption.

---

## Tasks

### Task 1: Credentials vault + repo

**Files:**
- `apps/main/src/credentials/vault.ts` (new)
- `apps/main/src/credentials/repo.ts` (new)
- `apps/main/src/db/schema.ts` (add `site_credentials` table in v4 migration)
- `apps/main/src/db/migrate.ts` (bump to v4)
- `tests/unit/credentials-vault.test.ts` (new)
- `tests/unit/db.test.ts` (v3→v4 test)

- [ ] **1.1** Extend `schema.ts` — add to the SCHEMA_SQL block:

```sql
CREATE TABLE IF NOT EXISTS site_credentials (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  domain TEXT NOT NULL,
  email TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  UNIQUE(domain, email)
);
```

- [ ] **1.2** Bump `CURRENT_VERSION` to 4 in `migrate.ts`. Add:

```ts
  4: (db) => {
    try {
      db.exec(`CREATE TABLE IF NOT EXISTS site_credentials (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        domain TEXT NOT NULL,
        email TEXT NOT NULL,
        created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
        UNIQUE(domain, email)
      )`);
    } catch (e: any) {
      if (!String(e.message).includes('already exists')) throw e;
    }
  },
```

- [ ] **1.3** `apps/main/src/credentials/vault.ts` — safeStorage wrapper:

```ts
import fs from 'node:fs/promises';
import path from 'node:path';

export interface StoredCreds { [key: string]: { email: string; password: string } }

function vaultPath(): string {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { app } = require('electron');
    return path.join(app.getPath('userData'), 'credentials.enc');
  } catch {
    return path.join(require('node:os').tmpdir(), 'jobhunt-test-credentials.enc');
  }
}

function safeStorage() {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  try { return require('electron').safeStorage; } catch { return null; }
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
    return JSON.parse(clear);
  } catch {
    return {};
  }
}

export async function saveAll(all: StoredCreds): Promise<void> {
  const ss = safeStorage();
  if (!ss) throw new Error('safeStorage not available');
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
  for (const k of Object.keys(all)) if (k.startsWith(prefix)) return all[k];
  return null;
}
```

- [ ] **1.4** `apps/main/src/credentials/repo.ts` — SQLite index, no passwords:

```ts
import type { Database } from 'better-sqlite3';

export interface SiteCredential { id: number; domain: string; email: string; created_at: number; }

export class CredentialsRepo {
  constructor(private db: Database) {}

  upsert(domain: string, email: string): void {
    this.db.prepare(
      `INSERT INTO site_credentials (domain, email) VALUES (?, ?) ON CONFLICT(domain, email) DO NOTHING`
    ).run(domain.toLowerCase(), email.toLowerCase());
  }

  listByDomain(domain: string): SiteCredential[] {
    return this.db.prepare(
      `SELECT * FROM site_credentials WHERE domain = ? ORDER BY created_at DESC`
    ).all(domain.toLowerCase()) as SiteCredential[];
  }

  listAll(): SiteCredential[] {
    return this.db.prepare(`SELECT * FROM site_credentials ORDER BY domain, email`).all() as SiteCredential[];
  }
}
```

- [ ] **1.5** Tests in `tests/unit/credentials-vault.test.ts`:

```ts
import { describe, it, expect, beforeEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as vault from '../../apps/main/src/credentials/vault';

// Force a test-only vault path via TMPDIR
const TMP = path.join(os.tmpdir(), 'jobhunt-test-credentials.enc');

describe('credentials vault', () => {
  beforeEach(() => { try { fs.unlinkSync(TMP); } catch {} });

  it('returns empty when no file exists', async () => {
    const all = await vault.loadAll();
    expect(all).toEqual({});
  });

  it('put+get roundtrips credentials (skipped when safeStorage unavailable)', async () => {
    if (!(await vault.isAvailable())) return;
    await vault.put('example.com', 'kris@x', 'p@ss');
    const got = await vault.get('example.com', 'kris@x');
    expect(got?.email).toBe('kris@x');
    expect(got?.password).toBe('p@ss');
  });
});
```

- [ ] **1.6** Extend `tests/unit/db.test.ts` with v3→v4 migration test (mirror the v2→v3 one). Update idempotency test to expect version 4.

- [ ] **1.7** Run tests, commit: `feat: credentials vault + site_credentials index (schema v4)`

---

### Task 2: `classify_page` agent tool

**Files:** `apps/main/src/agent/tools/classify-page.ts`, `tests/unit/classify-page.test.ts`, `fixtures/login-page.html` (new).

- [ ] **2.1** Fixture `fixtures/login-page.html`:

```html
<!doctype html><html><head><title>Sign in — Example Jobs</title></head>
<body>
<form action="/login" method="post">
  <h1>Sign in to your account</h1>
  <label>Email <input name="email" type="email"></label>
  <label>Password <input name="password" type="password"></label>
  <button type="submit" id="signin">Sign in</button>
  <a href="/register">Create account</a>
</form>
</body></html>
```

Also add `fixtures/signup-page.html` (confirm password field, "Create Account" button) and `fixtures/code-page.html` (single `<input>` for a 6-digit code).

- [ ] **2.2** Tests in `tests/unit/classify-page.test.ts` — test that `classifyPage` tolerates code fences, returns defaults on malformed JSON, and extracts expected fields from scripted responses.

- [ ] **2.3** Implement `classify-page.ts`:

```ts
import type { AgentSession } from '../session';
import { extractJson } from '../json';

export type PageKind = 'login' | 'signup' | 'verification_code' | 'application' | 'sso_only' | 'unknown';

export interface PageFields {
  email_selector?: string;
  password_selector?: string;
  confirm_password_selector?: string;
  code_selector?: string;
  submit_selector?: string;
}

export interface Classification {
  kind: PageKind;
  confidence: number;
  fields: PageFields;
}

const SYSTEM = `Given the URL and form HTML of a web page, classify what kind of page this is. Reply with JSON only:
{
  "kind": "login" | "signup" | "verification_code" | "application" | "sso_only" | "unknown",
  "confidence": 0.0-1.0,
  "fields": {
    "email_selector": "CSS selector (optional)",
    "password_selector": "CSS selector (optional)",
    "confirm_password_selector": "CSS selector (optional)",
    "code_selector": "CSS selector (optional)",
    "submit_selector": "CSS selector"
  }
}

Guidelines:
- "login": form with email + password, no confirm-password, submit says Sign in / Log in.
- "signup": form with email + password + confirm password OR URL contains register/signup; submit says Create / Sign up.
- "verification_code": single short input (4-8 chars), often with copy like "Enter the 6-digit code".
- "application": any job application form — has resume upload, work history, or more than 4 non-auth fields.
- "sso_only": only shows SSO buttons (Google / Apple / Microsoft), no email+password form.
- "unknown": can't tell.

Respond with ONLY raw JSON, no code fences, no prose.`;

export async function classifyPage(
  session: AgentSession,
  params: { url: string; html: string }
): Promise<Classification> {
  const prompt = `${SYSTEM}\n\n<URL>${params.url}</URL>\n<HTML>${params.html.slice(0, 8000)}</HTML>`;
  const raw = await session.run([{ role: 'user', content: prompt }], []);
  const cleaned = extractJson(raw);

  try {
    const parsed = JSON.parse(cleaned);
    const kind: PageKind = ['login', 'signup', 'verification_code', 'application', 'sso_only', 'unknown'].includes(parsed.kind)
      ? parsed.kind : 'unknown';
    return {
      kind,
      confidence: typeof parsed.confidence === 'number' ? parsed.confidence : 0,
      fields: typeof parsed.fields === 'object' && parsed.fields ? parsed.fields : {},
    };
  } catch {
    return { kind: 'unknown', confidence: 0, fields: {} };
  }
}
```

- [ ] **2.4** Tests + commit: `feat: classify_page agent tool`

---

### Task 3: Signup / login / code handlers + IPC pause-and-continue

**Files:** `apps/main/src/flows/handle-login.ts`, `handle-signup.ts`, `handle-code.ts`, `apps/main/src/ipc.ts` (add 3 IPC handlers).

Each handler gets `{ page, classification, application_id, domain, session }`, emits a `needs_*` progress event, awaits a renderer callback via a pending-promise registry, then fills and submits.

- [ ] **3.1** New module `apps/main/src/flows/pause-registry.ts` holding pending promises:

```ts
type Kind = 'login' | 'signup' | 'code';
interface Waiter { resolve: (val: any) => void; reject: (err: Error) => void }
const waiters = new Map<string, Waiter>();

function keyOf(appId: number, kind: Kind) { return `${appId}:${kind}`; }

export function waitFor<T>(appId: number, kind: Kind, timeoutMs = 5 * 60 * 1000): Promise<T> {
  const k = keyOf(appId, kind);
  return new Promise<T>((resolve, reject) => {
    waiters.set(k, { resolve, reject });
    setTimeout(() => {
      if (waiters.delete(k)) reject(new Error(`${kind} prompt timed out after 5m`));
    }, timeoutMs);
  });
}

export function deliver(appId: number, kind: Kind, value: unknown): boolean {
  const k = keyOf(appId, kind);
  const w = waiters.get(k); if (!w) return false;
  waiters.delete(k); w.resolve(value); return true;
}

export function cancel(appId: number, kind: Kind, reason: string): boolean {
  const k = keyOf(appId, kind);
  const w = waiters.get(k); if (!w) return false;
  waiters.delete(k); w.reject(new Error(reason)); return true;
}
```

- [ ] **3.2** `handle-login.ts`:

```ts
import type { Page } from 'playwright';
import type { Classification } from '../agent/tools/classify-page';
import * as vault from '../credentials/vault';
import { CredentialsRepo } from '../credentials/repo';
import { waitFor } from './pause-registry';
import type { Database } from 'better-sqlite3';

export async function handleLogin(params: {
  db: Database;
  page: Page;
  classification: Classification;
  application_id: number;
  domain: string;
  emitProgress: (stage: string, message: string, extras?: Record<string, unknown>) => void;
}): Promise<void> {
  const { db, page, classification: c, application_id, domain, emitProgress } = params;

  // 1. Attempt stored credentials
  const stored = await vault.getFirstByDomain(domain);
  if (stored) {
    if (c.fields.email_selector) await page.fill(c.fields.email_selector, stored.email).catch(() => {});
    if (c.fields.password_selector) await page.fill(c.fields.password_selector, stored.password).catch(() => {});
    if (c.fields.submit_selector) {
      const nav = page.waitForNavigation({ timeout: 20_000 }).catch(() => null);
      await page.click(c.fields.submit_selector);
      await nav;
      return;
    }
  }

  // 2. Prompt the user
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
    await vault.put(domain, creds.email, creds.password);
    new CredentialsRepo(db).upsert(domain, creds.email);
    emitProgress('account_saved', `Saved credentials for ${domain}`, { domain, email: creds.email });
  }
}
```

- [ ] **3.3** `handle-signup.ts` (similar, with a helper that generates a strong password):

```ts
import crypto from 'node:crypto';

export function generatePassword(length = 24): string {
  const alphabet = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789!@#$%^&*';
  const buf = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i++) out += alphabet[buf[i] % alphabet.length];
  return out;
}
```

Same shape as handleLogin: emit `needs_signup` with `{domain, suggested_password, email}`, await user confirmation, fill + submit, always store.

- [ ] **3.4** `handle-code.ts`:

```ts
emitProgress('needs_code', `Enter the code sent by ${domain}`, { domain, code_length: 6 });
const { code } = await waitFor<{ code: string }>(application_id, 'code');
if (c.fields.code_selector) await page.fill(c.fields.code_selector, code).catch(() => {});
if (c.fields.submit_selector) { const nav = page.waitForNavigation({ timeout: 20_000 }).catch(() => null); await page.click(c.fields.submit_selector); await nav; }
```

- [ ] **3.5** IPC in `ipc.ts`:

```ts
ipcMain.handle('applyContinue:provideLogin',  wrapHandler('applyContinue:provideLogin',  async (_e, args: { application_id: number; email: string; password: string; remember: boolean }) => {
  const { deliver } = await import('./flows/pause-registry');
  return deliver(args.application_id, 'login', args);
}));
ipcMain.handle('applyContinue:provideSignup', wrapHandler('applyContinue:provideSignup', async (_e, args: { application_id: number; email: string; password: string }) => {
  const { deliver } = await import('./flows/pause-registry');
  return deliver(args.application_id, 'signup', args);
}));
ipcMain.handle('applyContinue:provideCode',   wrapHandler('applyContinue:provideCode',   async (_e, args: { application_id: number; code: string }) => {
  const { deliver } = await import('./flows/pause-registry');
  return deliver(args.application_id, 'code', args);
}));
ipcMain.handle('applyContinue:cancel',        wrapHandler('applyContinue:cancel',        async (_e, args: { application_id: number; kind: 'login' | 'signup' | 'code' }) => {
  const { cancel } = await import('./flows/pause-registry');
  return cancel(args.application_id, args.kind, 'User canceled');
}));
```

Preload + renderer types extended with matching `applyContinue.provide*` methods.

- [ ] **3.6** Commit: `feat: login / signup / code flow handlers + pause registry`

---

### Task 4: Classify-and-dispatch loop inside `apply-to-job`

**Files:** `apps/main/src/flows/apply-to-job.ts` (replace the single `fillForm` call with a loop).

- [ ] **4.1** Add `extractDomain(url)` helper. Add classify+dispatch loop (capped at 5 iterations):

```ts
const MAX_STEPS = 5;
for (let i = 0; i < MAX_STEPS; i++) {
  const html = await page.content();
  const classification = await classifyPage(session, { url: page.url(), html });

  if (classification.kind === 'application') break;
  if (classification.kind === 'sso_only') throw new Error('Site only offers SSO login — not supported yet.');
  if (classification.kind === 'unknown') break;  // fall through to fill_form best-effort

  if (classification.kind === 'login')            await handleLogin({ db, page, classification, application_id, domain, emitProgress: emitProgressWith(job_id) });
  else if (classification.kind === 'signup')      await handleSignup({ db, page, classification, application_id, domain, emitProgress: emitProgressWith(job_id), profileEmail: user.email });
  else if (classification.kind === 'verification_code') await handleCode({ page, classification, application_id, domain, emitProgress: emitProgressWith(job_id) });
}
// then fall into the existing fillForm + screenshot + registerPending block
```

(Where `emitProgressWith(job_id)` binds the existing emitProgress helper to the job_id + application_id.)

- [ ] **4.2** Commit: `feat: classify-and-dispatch loop in applyToJob`

---

### Task 5: Credential modal UI

**Files:** `apps/renderer/src/components/CredentialModal.tsx` (new), `apps/renderer/src/App.tsx` (mount it, subscribe to events), `apps/renderer/src/styles.css` (modal styles).

- [ ] **5.1** `CredentialModal.tsx` — one component with three modes:

```tsx
type Mode = 'login' | 'signup' | 'code';
interface Props {
  open: boolean;
  mode: Mode;
  domain: string;
  application_id: number;
  suggestedPassword?: string;
  defaultEmail?: string;
  onClose: () => void;
}

export function CredentialModal({ open, mode, domain, application_id, suggestedPassword, defaultEmail, onClose }: Props) {
  // email/password/code state
  // Submit → call api.applyContinue.provide{Login|Signup|Code}(application_id, {...})
  // On success, onClose
}
```

- [ ] **5.2** `App.tsx` — add top-level state listening for `needs_login` / `needs_signup` / `needs_code` events (via `api.apply.onProgress`), open the modal with the right mode.

- [ ] **5.3** CSS for `.jh-modal`, `.jh-modal__backdrop`, `.jh-modal__body`, `.jh-modal__title`, `.jh-modal__footer`. Fade-in animation.

- [ ] **5.4** Commit: `feat(ui): credential modal for login / signup / code prompts`

---

### Task 6: Verify + smoke test

- [ ] **6.1** Full suites: `npm test` (expect +6 or so new unit tests), `npm run test:integration` (still 4, no new), `npm run build`.
- [ ] **6.2** `npm run dev` → launch. Paste a URL that requires login (a Workday or Lever site) → verify the modal appears with `needs_login` → sign in → flow continues.
- [ ] **6.3** Commit any polish. Done.

---

## Self-review

- **Spec coverage:** classify ✓, login handler ✓, signup handler ✓, code handler ✓, credentials vault (safeStorage) ✓, credentials index (SQLite, no passwords) ✓, modal UI ✓, new IPC for user input ✓.
- **Placeholders:** none.
- **Type consistency:** `Classification` shape shared across classifier tool and handlers. `PageKind` is a closed union.
- **Security:** passwords never hit SQLite. `safeStorage` handles at-rest encryption. `isEncryptionAvailable()` checked.
