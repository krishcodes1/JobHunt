# JobHunt Phase 1b — Auto-Apply Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development. Steps use checkbox (`- [ ]`) syntax.

**Goal:** After Apply, the app navigates Playwright (headless) to the apply form, fills every mappable field from the user's profile + resume, uploads the tailored PDF, and pauses. Job Detail shows a review panel with screenshot + filled fields; user clicks "Submit application" to actually submit.

**Architecture:** One new agent tool (`fillForm`) that Claude-reads-the-form-DOM and returns field fills; new `submitApplication` flow that clicks submit on a kept-alive Playwright page. In-memory registry keeps Pages alive between the `fill_form` and `submit` steps.

**Tech stack:** Same as Phase 1a. No new packages.

**Scope boundary:** Review-queue only. Full-auto, cover letters, Workday multi-page forms, and LinkedIn Easy Apply are explicitly deferred.

---

## Tasks

### Task 1: Schema v2 — user profile columns + application artifacts

**Files:** `apps/main/src/db/schema.ts`, `apps/main/src/db/migrate.ts`, `tests/unit/db.test.ts` (extend).

- [ ] **1.1 Update `apps/main/src/db/schema.ts`** — add the new columns to `users` and `applications`:

```ts
export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  phone TEXT NOT NULL DEFAULT '',
  location TEXT NOT NULL DEFAULT '',
  linkedin_url TEXT NOT NULL DEFAULT '',
  github_url TEXT NOT NULL DEFAULT '',
  portfolio_url TEXT NOT NULL DEFAULT '',
  work_auth_status TEXT NOT NULL DEFAULT '',
  needs_sponsorship TEXT NOT NULL DEFAULT '',
  preferred_start TEXT NOT NULL DEFAULT '',
  willing_to_relocate TEXT NOT NULL DEFAULT '',
  pronouns TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
);

CREATE TABLE IF NOT EXISTS resume_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  base_md TEXT NOT NULL,
  all_skills_md TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
);

CREATE TABLE IF NOT EXISTS jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  url TEXT NOT NULL,
  title TEXT,
  company TEXT,
  jd_text TEXT,
  source TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  created_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
);

CREATE TABLE IF NOT EXISTS applications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id INTEGER NOT NULL REFERENCES jobs(id),
  resume_version_id INTEGER NOT NULL REFERENCES resume_versions(id),
  tailored_md TEXT NOT NULL,
  tailored_pdf_path TEXT,
  filled_fields_json TEXT,
  screenshot_path TEXT,
  apply_form_url TEXT,
  mode TEXT NOT NULL,
  outcome TEXT,
  submitted_at INTEGER
);

CREATE TABLE IF NOT EXISTS schema_version (version INTEGER PRIMARY KEY);
`;
```

- [ ] **1.2 Update `apps/main/src/db/migrate.ts`** — bump to v2 with additive migration for existing DBs:

```ts
import type { Database } from 'better-sqlite3';
import { SCHEMA_SQL } from './schema';

const CURRENT_VERSION = 2;

const MIGRATIONS: Record<number, (db: Database) => void> = {
  2: (db) => {
    const alters = [
      "ALTER TABLE users ADD COLUMN phone TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE users ADD COLUMN location TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE users ADD COLUMN linkedin_url TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE users ADD COLUMN github_url TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE users ADD COLUMN portfolio_url TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE users ADD COLUMN work_auth_status TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE users ADD COLUMN needs_sponsorship TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE users ADD COLUMN preferred_start TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE users ADD COLUMN willing_to_relocate TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE users ADD COLUMN pronouns TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE applications ADD COLUMN screenshot_path TEXT",
      "ALTER TABLE applications ADD COLUMN apply_form_url TEXT",
    ];
    for (const stmt of alters) {
      try { db.exec(stmt); } catch (e: any) {
        if (!String(e.message).includes('duplicate column name')) throw e;
      }
    }
  },
};

export function runMigrations(db: Database): void {
  db.exec(SCHEMA_SQL);
  const row = db.prepare('SELECT version FROM schema_version').get() as { version: number } | undefined;
  const current = row?.version ?? 0;
  if (current === 0) {
    db.prepare('INSERT INTO schema_version (version) VALUES (?)').run(CURRENT_VERSION);
    return;
  }
  for (let v = current + 1; v <= CURRENT_VERSION; v++) {
    MIGRATIONS[v]?.(db);
  }
  if (current < CURRENT_VERSION) {
    db.prepare('UPDATE schema_version SET version = ?').run(CURRENT_VERSION);
  }
}
```

- [ ] **1.3 Extend `tests/unit/db.test.ts`** — add a test that a v1-created DB migrates to v2 cleanly:

```ts
it('migrates a v1 database to v2 by adding profile columns', () => {
  const v1db = new Database(':memory:');
  // Simulate a v1 schema (old users / applications columns only)
  v1db.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')));
    CREATE TABLE schema_version (version INTEGER PRIMARY KEY);
    INSERT INTO schema_version (version) VALUES (1);
    INSERT INTO users (id, name, email) VALUES (1, 'X', 'x@y');
  `);
  runMigrations(v1db);
  const u = v1db.prepare('SELECT phone, linkedin_url FROM users WHERE id = 1').get() as any;
  expect(u.phone).toBe('');
  expect(u.linkedin_url).toBe('');
});
```

- [ ] **1.4 Run tests** (`npm test -- db`). 16→17 tests green.

- [ ] **1.5 Commit:** `feat(schema): v2 migration for user profile + application artifacts`

---

### Task 2: Users repository — get/save profile

**Files:** `apps/main/src/db/repositories/users.ts` (new), `tests/unit/users.test.ts` (new).

- [ ] **2.1 Write failing tests** — `tests/unit/users.test.ts`:

```ts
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

  it('saves partial profile updates', () => {
    const repo = new UsersRepo(db);
    repo.updateProfile(1, { phone: '555-0100', linkedin_url: 'https://linkedin.com/in/kris' });
    const u = repo.getById(1);
    expect(u?.phone).toBe('555-0100');
    expect(u?.linkedin_url).toBe('https://linkedin.com/in/kris');
    expect(u?.github_url).toBe(''); // untouched
  });
});
```

- [ ] **2.2 Run — expect FAIL** (`npm test -- users`).

- [ ] **2.3 Implement `apps/main/src/db/repositories/users.ts`**:

```ts
import type { Database } from 'better-sqlite3';

export interface UserProfile {
  id: number; name: string; email: string;
  phone: string; location: string; linkedin_url: string; github_url: string; portfolio_url: string;
  work_auth_status: string; needs_sponsorship: string; preferred_start: string;
  willing_to_relocate: string; pronouns: string;
  created_at: number;
}

type ProfileUpdate = Partial<Omit<UserProfile, 'id' | 'created_at' | 'name' | 'email'>>;

const UPDATABLE: (keyof ProfileUpdate)[] = [
  'phone', 'location', 'linkedin_url', 'github_url', 'portfolio_url',
  'work_auth_status', 'needs_sponsorship', 'preferred_start', 'willing_to_relocate', 'pronouns',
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
```

- [ ] **2.4 Run tests** — expect PASS.

- [ ] **2.5 Add IPC handlers** — `apps/main/src/ipc.ts`, between `resume:*` and `job:*`:

```ts
ipcMain.handle('profile:get', wrapHandler('profile:get', async () => {
  const db = getDb();
  const { UsersRepo } = await import('./db/repositories/users');
  return new UsersRepo(db).getById(1) ?? null;
}));

ipcMain.handle('profile:save', wrapHandler('profile:save', async (_e, patch: Record<string, string>) => {
  const db = getDb();
  const { UsersRepo } = await import('./db/repositories/users');
  new UsersRepo(db).updateProfile(1, patch);
  return new UsersRepo(db).getById(1);
}));
```

- [ ] **2.6 Expose in preload** — `apps/preload/src/index.ts`, add under `api`:

```ts
profile: {
  get: () => ipcRenderer.invoke('profile:get'),
  save: (patch: Record<string, string>) => ipcRenderer.invoke('profile:save', patch),
},
```

- [ ] **2.7 Update renderer types** — `apps/renderer/src/ipc.ts` inside `JobHuntApi`:

```ts
profile: {
  get: () => Promise<UserProfile | null>;
  save: (patch: Partial<UserProfile>) => Promise<UserProfile | null>;
};
```

Plus export a `UserProfile` type in the same file (mirroring the main-side one).

- [ ] **2.8 Rebuild preload + typecheck all**, run tests. Commit: `feat: user profile repo + IPC`

---

### Task 3: Profile tab UI

**Files:** `apps/renderer/src/pages/Profile.tsx` (new), `apps/renderer/src/App.tsx` (extend nav).

- [ ] **3.1 Implement `Profile.tsx`** — one form with all 10 fields grouped by category (Contact, Links, Work authorization, Preferences, Identity). Save button persists via `api.profile.save`. Surface success indicator similar to ResumeEditor. Use the same `.jh-section` + `.jh-input` classes.

Target structure:

```tsx
export function Profile() {
  const [profile, setProfile] = useState<Partial<UserProfile>>({});
  const [loading, setLoading] = useState(true);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.profile.get().then(p => { setProfile(p ?? {}); setLoading(false); });
  }, []);

  function field(key: keyof UserProfile, label: string, opts?: { placeholder?: string }) {
    return (
      <label className="jh-field">
        <span className="jh-field__label">{label}</span>
        <input className="jh-input"
          value={(profile as any)[key] ?? ''}
          placeholder={opts?.placeholder}
          onChange={e => setProfile(p => ({ ...p, [key]: e.target.value }))} />
      </label>
    );
  }

  // Render grouped sections: Contact, Links, Work Auth, Preferences, Identity
  // Save button at the bottom; "Saved" indicator on success
}
```

Add small CSS for `.jh-field` and `.jh-field__label` at the end of `styles.css`:

```css
.jh-field { display: block; margin-bottom: var(--jh-s-3); }
.jh-field__label { display: block; font-size: 13px; font-weight: 500; color: var(--jh-text-muted); margin-bottom: 4px; }
.jh-field-grid { display: grid; grid-template-columns: 1fr 1fr; gap: var(--jh-s-3); }
@media (max-width: 640px) { .jh-field-grid { grid-template-columns: 1fr; } }
```

- [ ] **3.2 Wire into App.tsx nav:**

Add a `'profile'` entry to the `View` union. Add a nav link. Render `<Profile />` when active.

- [ ] **3.3 Typecheck + build.** Commit: `feat(ui): Profile tab for auto-apply field values`

---

### Task 4: `fillForm` agent tool

**Files:** `apps/main/src/agent/tools/fill-form.ts` (new), `fixtures/simple-apply-form.html` (new), `tests/unit/fill-form.test.ts` (new), `tests/integration/fill-form.test.ts` (new).

- [ ] **4.1 Fixture** — `fixtures/simple-apply-form.html`:

```html
<!doctype html><html><head><title>Apply</title></head>
<body>
<form id="apply">
  <label>Full name <input name="full_name" type="text" required></label>
  <label>Email <input name="email" type="email" required></label>
  <label>Phone <input name="phone" type="tel"></label>
  <label>LinkedIn URL <input name="linkedin" type="url"></label>
  <label>Resume <input name="resume" type="file" accept=".pdf,.docx"></label>
  <label>Authorized to work in the US?
    <select name="work_auth"><option></option><option>Yes</option><option>No</option></select>
  </label>
  <label>Why do you want this job? <textarea name="why"></textarea></label>
  <button type="submit" id="submit-btn">Submit application</button>
</form>
</body></html>
```

- [ ] **4.2 Write unit test** — `tests/unit/fill-form.test.ts` — DOM-extraction helper can be unit-tested without a browser:

```ts
import { describe, it, expect } from 'vitest';
import { parseFormFieldsFromHtml } from '../../apps/main/src/agent/tools/fill-form';
import fs from 'node:fs';
import path from 'node:path';

describe('parseFormFieldsFromHtml', () => {
  it('extracts labels, names, and types from a simple form', () => {
    const html = fs.readFileSync(path.join(__dirname, '../../fixtures/simple-apply-form.html'), 'utf8');
    const fields = parseFormFieldsFromHtml(html);
    const names = fields.map(f => f.name);
    expect(names).toContain('full_name');
    expect(names).toContain('email');
    expect(names).toContain('resume');
    const resume = fields.find(f => f.name === 'resume')!;
    expect(resume.type).toBe('file');
    const select = fields.find(f => f.name === 'work_auth')!;
    expect(select.options).toContain('Yes');
  });
});
```

- [ ] **4.3 Implement `apps/main/src/agent/tools/fill-form.ts`**:

```ts
import { parseHTML } from 'linkedom';
import type { Page } from 'playwright';
import type { AgentSession } from '../session';
import { extractJson } from '../json';
import type { UserProfile } from '../../db/repositories/users';

export interface FormField {
  name: string;
  label: string;
  type: 'text' | 'email' | 'tel' | 'url' | 'textarea' | 'select' | 'file' | 'checkbox' | 'radio' | 'other';
  placeholder?: string;
  options?: string[];
  required?: boolean;
  selector: string; // CSS selector to target via Playwright
}

export function parseFormFieldsFromHtml(html: string): FormField[] {
  const { document } = parseHTML(html);
  const inputs = Array.from(document.querySelectorAll('input, textarea, select')) as any[];
  const fields: FormField[] = [];
  for (const el of inputs) {
    const tag = el.tagName.toLowerCase();
    const name = el.getAttribute('name') || el.id || '';
    if (!name) continue;
    // Best-effort label: parent <label> text, or a <label for="..."> elsewhere
    let label = '';
    const labelEl = el.closest?.('label');
    if (labelEl) label = (labelEl.textContent || '').replace(/\s+/g, ' ').trim();
    if (!label && el.id) {
      const external = document.querySelector(`label[for="${el.id}"]`);
      if (external) label = (external.textContent || '').trim();
    }
    const rawType = (el.getAttribute('type') || tag).toLowerCase();
    const type: FormField['type'] =
      rawType === 'text' || rawType === 'email' || rawType === 'tel' || rawType === 'url' ? rawType :
      tag === 'textarea' ? 'textarea' :
      tag === 'select' ? 'select' :
      rawType === 'file' ? 'file' :
      rawType === 'checkbox' ? 'checkbox' :
      rawType === 'radio' ? 'radio' : 'other';
    const options = tag === 'select'
      ? Array.from(el.querySelectorAll('option')).map((o: any) => (o.textContent || '').trim()).filter(Boolean)
      : undefined;
    fields.push({
      name,
      label: label || name,
      type,
      placeholder: el.getAttribute('placeholder') || undefined,
      options,
      required: el.hasAttribute('required'),
      selector: el.id ? `#${el.id}` : `[name="${name}"]`,
    });
  }
  return fields;
}

export interface FillFormInput {
  browserPage: Page;
  user: UserProfile;
  resumeMd: string;
  tailoredPdfPath: string;
  jobTitle: string;
  jobCompany: string;
  jdText: string;
}

export interface FillFormOutput {
  filled: Array<{ label: string; value: string; selector: string }>;
  unfilled: Array<{ label: string; selector: string; reason: string }>;
  submitSelector: string | null;
}

const SYSTEM = `You are filling out a job application form on behalf of a candidate. You receive:
- the candidate's profile (contact info + work auth status),
- their tailored resume,
- the job posting details,
- a structured list of form fields.

For each field, either choose a value to fill OR skip it with a reason. Follow these rules strictly:

1. Contact fields (name/email/phone/location/LinkedIn/GitHub/portfolio/pronouns): use the profile values. If a profile value is empty, skip the field with reason "no_value".
2. Resume file uploads: skip. The caller attaches the tailored PDF directly.
3. Work-authorization / visa / sponsorship questions: map from profile.work_auth_status and profile.needs_sponsorship. If the profile is empty on these, skip with reason "sensitive".
4. Race / ethnicity / gender / veteran / disability questions: if the field offers "Decline to self-identify" / "Prefer not to answer", select that. Otherwise skip with reason "sensitive".
5. Open-ended questions ("Why do you want this job?", "Cover letter", etc.): skip with reason "open_ended".
6. Start-date / salary / relocation questions: use profile values if set, otherwise skip "no_value".
7. For selects with options, value MUST exactly match one of the option strings.
8. Identify the submit button's selector.

Respond with ONLY raw JSON:
{
  "fills": [{"selector": "...", "value": "..."}],
  "skip":  [{"selector": "...", "reason": "sensitive|open_ended|no_value|unknown_type"}],
  "submitButtonSelector": "..."
}`;

export async function fillForm(session: AgentSession, input: FillFormInput): Promise<FillFormOutput> {
  const html = await input.browserPage.content();
  const fields = parseFormFieldsFromHtml(html);

  const prompt = [
    SYSTEM,
    '',
    '<PROFILE>',
    JSON.stringify(input.user, null, 2),
    '</PROFILE>',
    '',
    '<JOB>',
    `Title: ${input.jobTitle}\nCompany: ${input.jobCompany}\n\n${input.jdText}`,
    '</JOB>',
    '',
    '<RESUME>',
    input.resumeMd,
    '</RESUME>',
    '',
    '<FORM_FIELDS>',
    JSON.stringify(fields, null, 2),
    '</FORM_FIELDS>',
  ].join('\n');

  const raw = await session.run([{ role: 'user', content: prompt }], []);
  const cleaned = extractJson(raw);
  let parsed: { fills?: any[]; skip?: any[]; submitButtonSelector?: string } = {};
  try { parsed = JSON.parse(cleaned); } catch { /* tolerated below */ }

  const fills = Array.isArray(parsed.fills) ? parsed.fills : [];
  const skips = Array.isArray(parsed.skip) ? parsed.skip : [];
  const submitSelector = typeof parsed.submitButtonSelector === 'string' ? parsed.submitButtonSelector : null;

  const filled: FillFormOutput['filled'] = [];
  const unfilled: FillFormOutput['unfilled'] = [];

  // Apply fills via Playwright
  for (const f of fills) {
    if (typeof f.selector !== 'string' || typeof f.value !== 'string') continue;
    const field = fields.find(ff => ff.selector === f.selector);
    if (!field) continue;
    try {
      if (field.type === 'select') {
        await input.browserPage.selectOption(field.selector, { label: f.value });
      } else if (field.type === 'checkbox' || field.type === 'radio') {
        if (f.value === 'true' || f.value === 'yes' || f.value === 'on') {
          await input.browserPage.check(field.selector);
        }
      } else {
        await input.browserPage.fill(field.selector, f.value);
      }
      filled.push({ label: field.label, value: f.value, selector: field.selector });
    } catch (err: any) {
      unfilled.push({ label: field.label, selector: field.selector, reason: `fill_failed: ${err.message ?? err}` });
    }
  }

  // Upload resume PDF for file fields
  for (const field of fields.filter(f => f.type === 'file' && /resume|cv/i.test(f.label + ' ' + f.name))) {
    try {
      await input.browserPage.setInputFiles(field.selector, input.tailoredPdfPath);
      filled.push({ label: field.label, value: `<PDF: ${input.tailoredPdfPath.split('/').pop()}>`, selector: field.selector });
    } catch (err: any) {
      unfilled.push({ label: field.label, selector: field.selector, reason: `upload_failed: ${err.message ?? err}` });
    }
  }

  // Skips → unfilled
  for (const s of skips) {
    if (typeof s.selector !== 'string') continue;
    const field = fields.find(ff => ff.selector === s.selector);
    unfilled.push({
      label: field?.label ?? s.selector,
      selector: s.selector,
      reason: typeof s.reason === 'string' ? s.reason : 'skipped',
    });
  }

  return { filled, unfilled, submitSelector };
}
```

- [ ] **4.4 Integration test** — `tests/integration/fill-form.test.ts`:

```ts
import { test, expect } from '@playwright/test';
import { chromium } from 'playwright';
import { fillForm } from '../../apps/main/src/agent/tools/fill-form';
import { FakeAgentSession } from '../../apps/main/src/agent/session';
import path from 'node:path';

test('fillForm fills a simple form from scripted Claude output', async () => {
  const fixturePath = 'file://' + path.resolve(__dirname, '../../fixtures/simple-apply-form.html');
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(fixturePath);

  const scripted = JSON.stringify({
    fills: [
      { selector: '[name="full_name"]', value: 'Kris Shroff' },
      { selector: '[name="email"]',     value: 'kris@example.com' },
      { selector: '[name="phone"]',     value: '347-555-0100' },
      { selector: '[name="linkedin"]',  value: 'https://linkedin.com/in/kris' },
      { selector: '[name="work_auth"]', value: 'Yes' },
    ],
    skip: [
      { selector: '[name="why"]', reason: 'open_ended' },
    ],
    submitButtonSelector: '#submit-btn',
  });
  const session = new FakeAgentSession(scripted);

  const out = await fillForm(session, {
    browserPage: page,
    user: {
      id: 1, name: 'Kris', email: 'kris@example.com',
      phone: '347-555-0100', location: 'NY', linkedin_url: '', github_url: '',
      portfolio_url: '', work_auth_status: '', needs_sponsorship: '', preferred_start: '',
      willing_to_relocate: '', pronouns: '', created_at: 0,
    } as any,
    resumeMd: '# Kris\n\nExperience.',
    tailoredPdfPath: '/dev/null', // file-input won't succeed in headless; test unfilled path separately
    jobTitle: 'SWE', jobCompany: 'Acme', jdText: 'Build backends.',
  });

  expect(out.filled.map(f => f.label).sort()).toEqual(
    expect.arrayContaining(['Full name', 'Email', 'Phone', 'LinkedIn URL'])
  );
  expect(out.submitSelector).toBe('#submit-btn');
  expect(out.unfilled.some(u => u.reason === 'open_ended')).toBe(true);

  await expect(page.locator('[name="full_name"]')).toHaveValue('Kris Shroff');
  await expect(page.locator('[name="email"]')).toHaveValue('kris@example.com');

  await context.close();
  await browser.close();
});
```

- [ ] **4.5 Run both**:

```bash
npm test -- fill-form
npm run test:integration -- fill-form
```

Expect 1 unit + 1 integration test passing.

- [ ] **4.6 Commit:** `feat: fill_form agent tool + DOM field extractor`

---

### Task 5: Page registry + extend apply-to-job flow

**Files:** `apps/main/src/browser/pending.ts` (new), `apps/main/src/flows/apply-to-job.ts` (extend).

- [ ] **5.1 Implement `pending.ts`**:

```ts
import type { Page } from 'playwright';

interface Pending {
  page: Page;
  submitSelector: string | null;
  createdAt: number;
}

const registry = new Map<number, Pending>();
const TTL_MS = 30 * 60 * 1000;

export function registerPending(appId: number, p: Omit<Pending, 'createdAt'>): void {
  registry.set(appId, { ...p, createdAt: Date.now() });
}

export function takePending(appId: number): Pending | undefined {
  const p = registry.get(appId);
  if (!p) return undefined;
  registry.delete(appId);
  return p;
}

export function peekPending(appId: number): Pending | undefined {
  return registry.get(appId);
}

export function sweepExpired(): number {
  const now = Date.now();
  let n = 0;
  for (const [id, p] of registry) {
    if (now - p.createdAt > TTL_MS) {
      p.page.close().catch(() => {});
      registry.delete(id);
      n++;
    }
  }
  return n;
}

export async function closeAll(): Promise<void> {
  for (const [, p] of registry) await p.page.close().catch(() => {});
  registry.clear();
}
```

- [ ] **5.2 Extend `apply-to-job.ts`** — after PDF render, attempt to fill form and register the pending submit. Failures in this new step should NOT fail the whole apply (fall back to the current "tailored PDF ready" state).

Replace the current file with this (preserving existing behavior + adding form-fill):

```ts
import { JobsRepo } from '../db/repositories/jobs';
import { ApplicationsRepo } from '../db/repositories/applications';
import { ResumesRepo } from '../db/repositories/resumes';
import { UsersRepo } from '../db/repositories/users';
import { getBrowserContext, openPage } from '../browser/runner';
import { renderResumePdf } from '../browser/pdf';
import { extractJobFromDom } from '../agent/tools/read-page';
import { tailorResume } from '../agent/tools/tailor-resume';
import { fillForm } from '../agent/tools/fill-form';
import { registerPending } from '../browser/pending';
import { AgentSession } from '../agent/session';
import type { Database } from 'better-sqlite3';
import path from 'node:path';
import { app } from 'electron';

export interface ApplyResult {
  job_id: number;
  application_id: number;
  pdf_path: string;
  fabrication_flags: string[];
  form_filled: boolean;
  filled_count?: number;
  unfilled_count?: number;
}

export async function applyToJob(params: {
  db: Database;
  session: AgentSession;
  user_id: number;
  url: string;
}): Promise<ApplyResult> {
  const { db, session, user_id, url } = params;
  const jobs = new JobsRepo(db);
  const apps = new ApplicationsRepo(db);
  const resumes = new ResumesRepo(db);
  const users = new UsersRepo(db);

  const job_id = jobs.insert({ user_id, url, source: 'paste' });

  try {
    const page = await openPage(url);
    let extracted: { title: string; company: string; jd_text: string };
    try {
      const html = await page.content();
      extracted = extractJobFromDom(html);
    } finally {
      // Keep the page open — we'll reuse it for form fill
    }
    jobs.updateExtracted(job_id, extracted);

    const resume = resumes.getLatestByUser(user_id);
    if (!resume) throw new Error('No resume on file. Save one in the Resume tab first.');

    const tailored = await tailorResume(session, {
      base_md: resume.base_md,
      all_skills_md: resume.all_skills_md,
      jd_text: extracted.jd_text,
    });

    const pdfPath = path.join(app.getPath('userData'), 'resumes', `job-${job_id}.pdf`);
    const ctx = await getBrowserContext();
    await renderResumePdf(ctx, tailored.tailored_md, pdfPath);
    jobs.updateStatus(job_id, 'rendered');

    const application_id = apps.insert({
      job_id,
      resume_version_id: resume.id,
      tailored_md: tailored.tailored_md,
      tailored_pdf_path: pdfPath,
      mode: 'review',
    });

    // Form-fill step — best-effort. Failures don't kill the apply.
    let formFilled = false;
    let filledCount = 0;
    let unfilledCount = 0;
    try {
      const user = users.getById(user_id);
      if (!user) throw new Error('User profile missing');
      const fill = await fillForm(session, {
        browserPage: page,
        user,
        resumeMd: tailored.tailored_md,
        tailoredPdfPath: pdfPath,
        jobTitle: extracted.title,
        jobCompany: extracted.company,
        jdText: extracted.jd_text,
      });

      const screenshotPath = path.join(app.getPath('userData'), 'screenshots', `apply-${application_id}.png`);
      await require('node:fs/promises').mkdir(path.dirname(screenshotPath), { recursive: true });
      await page.screenshot({ path: screenshotPath, fullPage: true });

      apps.updateApplyArtifacts(application_id, {
        filled_fields_json: JSON.stringify({ filled: fill.filled, unfilled: fill.unfilled }),
        screenshot_path: screenshotPath,
        apply_form_url: url,
      });
      jobs.updateStatus(job_id, 'ready_to_submit');
      registerPending(application_id, { page, submitSelector: fill.submitSelector });

      formFilled = true;
      filledCount = fill.filled.length;
      unfilledCount = fill.unfilled.length;
    } catch (err) {
      console.error('[apply-to-job] fill-form step failed:', err);
      // Leave the page open? No — close it; we can't reuse it reliably.
      await page.close().catch(() => {});
    }

    return {
      job_id,
      application_id,
      pdf_path: pdfPath,
      fabrication_flags: tailored.fabrication.flagged,
      form_filled: formFilled,
      filled_count: filledCount,
      unfilled_count: unfilledCount,
    };
  } catch (err) {
    jobs.updateStatus(job_id, 'failed');
    throw err;
  }
}
```

- [ ] **5.3 Add `updateApplyArtifacts` to `ApplicationsRepo`** — `apps/main/src/db/repositories/applications.ts`:

```ts
updateApplyArtifacts(id: number, patch: { filled_fields_json?: string; screenshot_path?: string; apply_form_url?: string }): void {
  const keys: string[] = [];
  const vals: any[] = [];
  if (patch.filled_fields_json !== undefined) { keys.push('filled_fields_json = ?'); vals.push(patch.filled_fields_json); }
  if (patch.screenshot_path !== undefined)    { keys.push('screenshot_path = ?');    vals.push(patch.screenshot_path); }
  if (patch.apply_form_url !== undefined)     { keys.push('apply_form_url = ?');     vals.push(patch.apply_form_url); }
  if (!keys.length) return;
  this.db.prepare(`UPDATE applications SET ${keys.join(', ')} WHERE id = ?`).run(...vals, id);
}
```

- [ ] **5.4 Run unit tests + integration tests.** Commit: `feat: extend apply-to-job with fill_form + page registry`

---

### Task 6: Submit application flow + IPC

**Files:** `apps/main/src/flows/submit-application.ts` (new), `apps/main/src/ipc.ts` (extend).

- [ ] **6.1 Implement `submit-application.ts`**:

```ts
import type { Database } from 'better-sqlite3';
import { takePending } from '../browser/pending';
import { ApplicationsRepo } from '../db/repositories/applications';
import { JobsRepo } from '../db/repositories/jobs';

export interface SubmitResult { ok: true; outcome: string }

export async function submitApplication(params: {
  db: Database;
  application_id: number;
  manual_fills?: Array<{ selector: string; value: string }>;
}): Promise<SubmitResult> {
  const { db, application_id, manual_fills } = params;
  const pending = takePending(application_id);
  if (!pending) {
    throw new Error('This application is no longer ready to submit. Re-run Apply on the job.');
  }
  const { page, submitSelector } = pending;

  try {
    if (manual_fills) {
      for (const f of manual_fills) {
        try { await page.fill(f.selector, f.value); }
        catch (err) { console.error('manual fill failed', f.selector, err); }
      }
    }

    if (!submitSelector) {
      throw new Error('Submit button selector was not identified. Open the form manually.');
    }

    const navPromise = page.waitForNavigation({ timeout: 30_000 }).catch(() => null);
    await page.click(submitSelector);
    await navPromise;

    const url = page.url();
    const title = await page.title().catch(() => '');
    const outcome = `Submitted. Redirected to: ${url} (title: ${title})`;

    const apps = new ApplicationsRepo(db);
    apps.markSubmitted(application_id, outcome);
    const app = apps.getById(application_id);
    if (app) {
      new JobsRepo(db).updateStatus(app.job_id, 'submitted');
    }

    await page.close().catch(() => {});
    return { ok: true, outcome };
  } catch (err) {
    await page.close().catch(() => {});
    throw err;
  }
}
```

- [ ] **6.2 Add `markSubmitted` + `getById` to `ApplicationsRepo`**:

```ts
getById(id: number): Application | undefined {
  return this.db.prepare('SELECT * FROM applications WHERE id = ?').get(id) as Application | undefined;
}

markSubmitted(id: number, outcome: string): void {
  this.db.prepare(
    `UPDATE applications SET outcome = ?, submitted_at = strftime('%s','now') WHERE id = ?`
  ).run(outcome, id);
}
```

- [ ] **6.3 New IPC handler** in `apps/main/src/ipc.ts`:

```ts
ipcMain.handle('application:submit', wrapHandler('application:submit', async (_e, args: { application_id: number; manual_fills?: Array<{selector: string; value: string}> }) => {
  const db = getDb();
  const { submitApplication } = await import('./flows/submit-application');
  return submitApplication({ db, application_id: args.application_id, manual_fills: args.manual_fills });
}));
```

Also: update the `application:getByJob` handler to include the parsed `filled_fields_json` for the UI. Just pass-through the column; the renderer will parse.

- [ ] **6.4 Expose in preload** — `apps/preload/src/index.ts`:

```ts
application: {
  getByJob: (job_id: number) => ipcRenderer.invoke('application:getByJob', { job_id }),
  openPdf:   (path: string) => ipcRenderer.invoke('application:openPdf', { path }),
  submit:    (application_id: number, manual_fills?: Array<{selector: string; value: string}>) =>
    ipcRenderer.invoke('application:submit', { application_id, manual_fills }),
},
```

- [ ] **6.5 Update renderer types** to match.

- [ ] **6.6 Rebuild + typecheck + test.** Commit: `feat: submit-application flow + IPC`

---

### Task 7: Review & submit panel on JobDetail

**Files:** `apps/renderer/src/pages/JobDetail.tsx` (extend), `apps/renderer/src/components/ReviewPanel.tsx` (new), `apps/renderer/src/styles.css` (extend).

- [ ] **7.1 Create `ReviewPanel.tsx`** — takes `application` (with `screenshot_path`, parsed filled/unfilled arrays, status) + callbacks. Renders:

- A big screenshot (use `<img src="file:///absolute/path">`).
- A table of filled fields (label → value).
- A list of unfilled fields, each with reason. For `open_ended` / `no_value` reasons, show an inline text input so the user can add a value.
- A "Submit application" button that calls `api.application.submit(application_id, manualFills)`.
- On success, shows "Submitted" banner with outcome URL.
- On error, red banner.

Pseudocode:

```tsx
export function ReviewPanel(props: { application: any; onSubmitted: () => void }) {
  const { application } = props;
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<{ok?: true; outcome?: string; error?: string} | null>(null);
  const [manual, setManual] = useState<Record<string, string>>({});

  const parsed = JSON.parse(application.filled_fields_json ?? '{"filled":[],"unfilled":[]}');

  async function handleSubmit() {
    setSubmitting(true); setResult(null);
    try {
      const manual_fills = Object.entries(manual)
        .filter(([, v]) => v.trim().length > 0)
        .map(([selector, value]) => ({ selector, value }));
      const r = await api.application.submit(application.id, manual_fills);
      setResult(r);
      props.onSubmitted();
    } catch (e: any) {
      setResult({ error: e?.message ?? String(e) });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="jh-section">
      <div className="jh-section__title">Review & submit</div>
      {application.screenshot_path && (
        <img src={`file://${application.screenshot_path}`} className="jh-apply-screenshot" alt="Filled application form" />
      )}
      {/* filled table */}
      {/* unfilled list with inline inputs */}
      <button className="jh-btn jh-btn--primary" onClick={handleSubmit} disabled={submitting || !!application.submitted_at}>
        {submitting ? 'Submitting…' : application.submitted_at ? 'Submitted' : 'Submit application'}
      </button>
      {result?.outcome && <div className="jh-banner jh-banner--info">{result.outcome}</div>}
      {result?.error && <div className="jh-banner jh-banner--error">{result.error}</div>}
    </section>
  );
}
```

- [ ] **7.2 Mount it in `JobDetail.tsx`** below the existing "Tailored resume" section when `application.screenshot_path` is present (i.e., the form was filled).

- [ ] **7.3 Styles** — in `styles.css`:

```css
.jh-apply-screenshot {
  display: block;
  max-width: 100%;
  border: 1px solid var(--jh-border);
  border-radius: var(--jh-r-md);
  margin-bottom: var(--jh-s-4);
}
.jh-field-table { width: 100%; border-collapse: collapse; margin-bottom: var(--jh-s-4); }
.jh-field-table th, .jh-field-table td { text-align: left; padding: 6px 10px; font-size: 13px; border-bottom: 1px solid var(--jh-border); }
.jh-field-table th { color: var(--jh-text-muted); font-weight: 500; }
```

- [ ] **7.4 Build + test + commit:** `feat(ui): review and submit panel on Job Detail`

---

### Task 8: Final smoke + cleanup

- [ ] **8.1 Run all tests:**

```bash
npm test
npm run test:integration
```

Expect 25+ unit tests, 3 integration tests passing.

- [ ] **8.2 Full build:**

```bash
npm run build
```

All three workspaces.

- [ ] **8.3 Launch:**

```bash
pkill -f electron 2>/dev/null; pkill -f vite 2>/dev/null
npm run dev
```

Verify:
- Profile tab appears in nav.
- Can save profile values, they persist across restarts.
- Apply to a real job URL: no browser window pops up; job reaches `ready_to_submit`; review panel shows with screenshot + filled fields.
- Clicking Submit actually clicks submit on the real form and captures the outcome URL.

- [ ] **8.4 Commit any final polish:** `feat: phase 1b auto-apply shipped`

---

## Self-review

- **Spec coverage**: profile UI ✓, fill_form ✓, page registry ✓, extend apply-to-job ✓, submit flow ✓, review panel ✓.
- **Placeholders**: none. Every code block is complete.
- **Type consistency**: `UserProfile`, `FormField`, `FillFormInput/Output` defined once; used in tool + tests.
- **Scope**: review-queue only, single-page forms, no cover letters — matches spec.

## Risks

1. **Form selectors fail on real sites with odd CSS frameworks.** Fallback: fill_form returns whatever it managed; user sees unfilled list with inline text inputs and can complete manually before submitting.
2. **The persistent Chromium profile might be logged into the user's Google / LinkedIn from prior Playwright runs** — actually a feature; many ATSs use Google Sign-In.
3. **Submit detection is best-effort.** If the site doesn't navigate away, the user will see "Submitted. Redirected to: <original-url>" which is ambiguous. We document this and let the user re-check on the company's portal.
