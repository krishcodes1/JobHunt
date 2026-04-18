# JobHunt Phase 1a — Walking Skeleton Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stand up the Electron + Claude-Agent-SDK + Playwright + SQLite skeleton and prove the core tailoring pipeline end-to-end: user launches the app, authenticates once with their Claude Max subscription, pastes a job URL, and sees the extracted JD + tailored resume + rendered PDF.

**Architecture:** Electron (main + preload + renderer) in a single npm workspace. Main process owns a Claude Agent SDK session (OAuth'd to Max), a Playwright runner with a persistent Chromium profile, and a SQLite database. The renderer is a React app talking to main via IPC. No server, no cloud.

**Tech Stack:** Electron 30+, TypeScript, React 18, Vite, `@anthropic-ai/claude-agent-sdk`, Playwright, `better-sqlite3`, CodeMirror 6 (Markdown editor), `keytar`, Vitest (unit), Playwright Test (integration).

---

## Scope

This is **Phase 1a** of the JobHunt project. See [design doc](../specs/2026-04-17-jobhunt-desktop-app-design.md) for the full picture.

**In scope here:**
- Monorepo + Electron + React scaffold that launches.
- SQLite schema and migrations for jobs / applications / resume_versions / users.
- Claude Agent SDK session wired to the user's Claude Max subscription via OAuth, with credentials in the OS keychain.
- Playwright runner with a persistent profile.
- Agent tools: `read_page`, `tailor_resume`, `fabrication_guard`.
- Markdown resume editor in the UI.
- Dashboard: paste a URL → see job card → click → see tailored resume + diff + PDF preview.
- Unit and integration tests for the intelligence layer (tailoring, fabrication guard, JD extraction).

**Out of scope here (belongs in 1b / 2 / 3):**
- Form auto-filling. The `fill_form` tool, review-queue UI, and submit flow.
- Chrome extension + localhost WebSocket server.
- Active search worker.
- Full-auto mode + guardrails + circuit breakers.
- Packaging (electron-builder), code signing, auto-update.

By the end of Phase 1a, a user can run `npm run dev`, sign in once, and produce a tailored resume PDF for any job URL. That's a real, useful tool on its own.

---

## File Structure

All paths relative to `/Users/krish/Desktop/DEV/jobhunt`.

```
jobhunt/
├── package.json                        # npm workspace root
├── tsconfig.base.json                  # shared TS config
├── .gitignore
├── vitest.config.ts                    # unit test runner
├── playwright.config.ts                # integration test runner
│
├── apps/
│   ├── main/                           # Electron main process (Node)
│   │   ├── package.json
│   │   ├── tsconfig.json
│   │   ├── vite.config.ts              # Electron main build
│   │   └── src/
│   │       ├── index.ts                # Electron entry: app.whenReady, create window
│   │       ├── window.ts               # BrowserWindow + preload wiring
│   │       ├── ipc.ts                  # Registers IPC handlers
│   │       ├── db/
│   │       │   ├── client.ts           # better-sqlite3 singleton + migrations bootstrap
│   │       │   ├── schema.ts           # SQL for CREATE TABLE
│   │       │   ├── migrate.ts          # Migration runner (schema_version table)
│   │       │   └── repositories/
│   │       │       ├── jobs.ts         # insert, getById, listByUser, updateStatus
│   │       │       ├── applications.ts # insert, getByJobId
│   │       │       └── resumes.ts      # getLatestByUser, save (creates new version row)
│   │       ├── agent/
│   │       │   ├── auth.ts             # OAuth flow (Max) + keytar credential storage
│   │       │   ├── session.ts          # Wraps Claude Agent SDK client
│   │       │   └── tools/
│   │       │       ├── read-page.ts    # Tool: fetch URL → { title, company, jd_text }
│   │       │       ├── tailor-resume.ts      # Tool: (base_md, jd_text) → { tailored_md, diff }
│   │       │       └── fabrication-guard.ts  # Pure function: flags new entities in tailored vs base
│   │       ├── browser/
│   │       │   ├── runner.ts           # Playwright wrapper: singleton persistent-profile browser
│   │       │   └── pdf.ts              # Markdown → HTML → print-to-PDF
│   │       └── flows/
│   │           └── apply-to-job.ts     # Orchestrates: ingest URL → extract JD → tailor → render PDF
│   │
│   ├── preload/                        # Electron preload (isolated world bridge)
│   │   ├── package.json
│   │   ├── tsconfig.json
│   │   └── src/index.ts                # contextBridge.exposeInMainWorld('jobhunt', { ... })
│   │
│   └── renderer/                       # React UI
│       ├── package.json
│       ├── tsconfig.json
│       ├── vite.config.ts
│       ├── index.html
│       └── src/
│           ├── main.tsx                # ReactDOM.render
│           ├── App.tsx                 # Route switch (Dashboard | ResumeEditor | JobDetail)
│           ├── ipc.ts                  # Typed wrapper around window.jobhunt
│           ├── pages/
│           │   ├── Dashboard.tsx       # List of jobs + paste-URL form
│           │   ├── ResumeEditor.tsx    # CodeMirror for base.md + all_skills.md
│           │   └── JobDetail.tsx       # Shows JD + tailored resume + PDF link + diff
│           └── components/
│               ├── JobCard.tsx
│               ├── AddJobForm.tsx
│               └── MarkdownEditor.tsx
│
├── fixtures/
│   ├── base-resume.md                  # Sample CS-student resume for tests
│   ├── all-skills.md                   # Sample master skills list
│   ├── sample-jd.txt                   # Sample JD text
│   └── greenhouse-job-page.html        # Saved static snapshot of a Greenhouse job page
│
├── tests/
│   ├── unit/
│   │   ├── tailor-resume.test.ts
│   │   ├── fabrication-guard.test.ts
│   │   └── read-page.test.ts
│   └── integration/
│       └── apply-flow.test.ts          # End-to-end against local file:// fixtures
│
└── docs/superpowers/
    ├── specs/2026-04-17-jobhunt-desktop-app-design.md
    └── plans/2026-04-17-jobhunt-phase-1a-walking-skeleton.md   (this file)
```

**File responsibility rules (so 1b slots in cleanly):**
- `apps/main/src/agent/tools/` is where new agent tools live. `fill-form.ts` will be added in 1b. Each tool is its own file with one export, so agent registration stays trivial.
- `apps/main/src/flows/` is where orchestrations live. `apply-to-job.ts` gets extended in 1b with the form-fill step; it does not grow sibling files that duplicate logic.
- `apps/renderer/src/pages/JobDetail.tsx` is where the review UI will grow in 1b. It already shows JD + tailored resume in 1a; the "approve + submit" buttons are a later addition.

---

## Tasks

### Task 1: Monorepo + Electron + React + Vite scaffold

**Files:**
- Create: `package.json`, `tsconfig.base.json`, `.gitignore`
- Create: `apps/main/package.json`, `apps/main/tsconfig.json`, `apps/main/src/index.ts`, `apps/main/src/window.ts`
- Create: `apps/preload/package.json`, `apps/preload/tsconfig.json`, `apps/preload/src/index.ts`
- Create: `apps/renderer/package.json`, `apps/renderer/tsconfig.json`, `apps/renderer/vite.config.ts`, `apps/renderer/index.html`, `apps/renderer/src/main.tsx`, `apps/renderer/src/App.tsx`
- Create: `apps/main/vite.config.ts`

- [ ] **Step 1.1: Root `package.json` with workspaces and dev script**

```json
{
  "name": "jobhunt",
  "private": true,
  "version": "0.0.1",
  "workspaces": ["apps/*"],
  "scripts": {
    "dev": "concurrently -n main,renderer -c cyan,magenta \"npm --workspace apps/main run dev\" \"npm --workspace apps/renderer run dev\"",
    "build": "npm --workspace apps/preload run build && npm --workspace apps/renderer run build && npm --workspace apps/main run build",
    "start": "electron apps/main/dist/index.js",
    "test": "vitest run",
    "test:integration": "playwright test"
  },
  "devDependencies": {
    "concurrently": "^8.2.2",
    "electron": "^30.0.0",
    "typescript": "^5.4.0",
    "vite": "^5.2.0",
    "vitest": "^1.5.0",
    "@playwright/test": "^1.44.0"
  }
}
```

- [ ] **Step 1.2: `tsconfig.base.json`**

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "resolveJsonModule": true,
    "jsx": "react-jsx",
    "isolatedModules": true,
    "noUncheckedIndexedAccess": true
  }
}
```

- [ ] **Step 1.3: `.gitignore`**

```
node_modules/
dist/
*.log
.env
.env.local
apps/*/dist/
data/
.DS_Store
```

- [ ] **Step 1.4: `apps/main/package.json`**

```json
{
  "name": "@jobhunt/main",
  "version": "0.0.1",
  "main": "dist/index.js",
  "scripts": {
    "dev": "vite build --watch --mode development",
    "build": "vite build"
  },
  "dependencies": {}
}
```

- [ ] **Step 1.5: `apps/main/vite.config.ts`**

```ts
import { defineConfig } from 'vite';
import { builtinModules } from 'module';

export default defineConfig({
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    lib: { entry: 'src/index.ts', formats: ['cjs'], fileName: () => 'index.js' },
    rollupOptions: {
      external: ['electron', ...builtinModules, ...builtinModules.map(m => `node:${m}`)],
    },
    target: 'node20',
    minify: false,
  },
});
```

- [ ] **Step 1.6: `apps/main/tsconfig.json`**

```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": { "outDir": "dist", "types": ["node"] },
  "include": ["src/**/*"]
}
```

- [ ] **Step 1.7: `apps/main/src/index.ts` — Electron entry**

```ts
import { app, BrowserWindow } from 'electron';
import { createMainWindow } from './window';

app.whenReady().then(() => {
  createMainWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
```

- [ ] **Step 1.8: `apps/main/src/window.ts`**

```ts
import { BrowserWindow } from 'electron';
import path from 'node:path';

export function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    webPreferences: {
      preload: path.join(__dirname, '../../preload/dist/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  if (process.env.NODE_ENV === 'development') {
    win.loadURL('http://localhost:5173');
    win.webContents.openDevTools({ mode: 'detach' });
  } else {
    win.loadFile(path.join(__dirname, '../../renderer/dist/index.html'));
  }
  return win;
}
```

- [ ] **Step 1.9: Preload package**

`apps/preload/package.json`:
```json
{ "name": "@jobhunt/preload", "version": "0.0.1", "main": "dist/index.js",
  "scripts": { "build": "tsc -p tsconfig.json" } }
```

`apps/preload/tsconfig.json`:
```json
{ "extends": "../../tsconfig.base.json",
  "compilerOptions": { "outDir": "dist", "module": "CommonJS", "types": ["node"] },
  "include": ["src/**/*"] }
```

`apps/preload/src/index.ts`:
```ts
import { contextBridge, ipcRenderer } from 'electron';

const api = {
  ping: () => ipcRenderer.invoke('ping'),
};

contextBridge.exposeInMainWorld('jobhunt', api);
export type JobHuntApi = typeof api;
```

- [ ] **Step 1.10: Renderer package**

`apps/renderer/package.json`:
```json
{
  "name": "@jobhunt/renderer",
  "version": "0.0.1",
  "scripts": { "dev": "vite", "build": "vite build" },
  "dependencies": { "react": "^18.3.0", "react-dom": "^18.3.0" },
  "devDependencies": {
    "@vitejs/plugin-react": "^4.3.0",
    "@types/react": "^18.3.0",
    "@types/react-dom": "^18.3.0"
  }
}
```

`apps/renderer/vite.config.ts`:
```ts
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: { port: 5173, strictPort: true },
  build: { outDir: 'dist' },
});
```

`apps/renderer/index.html`:
```html
<!doctype html>
<html lang="en">
  <head><meta charset="UTF-8" /><title>JobHunt</title></head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
```

`apps/renderer/src/main.tsx`:
```tsx
import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';

ReactDOM.createRoot(document.getElementById('root')!).render(<App />);
```

`apps/renderer/src/App.tsx`:
```tsx
import React, { useEffect, useState } from 'react';

export function App() {
  const [pong, setPong] = useState<string>('...');
  useEffect(() => { (window as any).jobhunt?.ping().then(setPong); }, []);
  return <div style={{ padding: 24, fontFamily: 'system-ui' }}>
    <h1>JobHunt</h1>
    <p>Bridge: {pong}</p>
  </div>;
}
```

`apps/renderer/tsconfig.json`:
```json
{ "extends": "../../tsconfig.base.json",
  "compilerOptions": { "outDir": "dist", "types": ["vite/client"], "lib": ["ES2022", "DOM"] },
  "include": ["src/**/*"] }
```

- [ ] **Step 1.11: Wire a test IPC handler in main** — Add to `apps/main/src/index.ts`:

```ts
import { ipcMain } from 'electron';
ipcMain.handle('ping', () => 'pong');
```

- [ ] **Step 1.12: Install deps and run**

```bash
npm install
npm --workspace apps/preload run build
npm run dev
```

Expected: Electron window opens, displays "JobHunt" heading, and "Bridge: pong" text (proves preload + IPC work).

- [ ] **Step 1.13: Commit**

```bash
git add -A
git commit -m "feat: scaffold Electron + React + TypeScript monorepo"
```

---

### Task 2: SQLite schema + migration runner

**Files:**
- Create: `apps/main/src/db/client.ts`, `apps/main/src/db/schema.ts`, `apps/main/src/db/migrate.ts`
- Create: `apps/main/src/db/repositories/jobs.ts`, `apps/main/src/db/repositories/applications.ts`, `apps/main/src/db/repositories/resumes.ts`
- Create: `tests/unit/db.test.ts`

- [ ] **Step 2.1: Install deps**

```bash
npm --workspace apps/main install better-sqlite3
npm --workspace apps/main install -D @types/better-sqlite3
```

- [ ] **Step 2.2: Write failing test** — `tests/unit/db.test.ts`:

```ts
import { describe, it, expect, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import { runMigrations } from '../../apps/main/src/db/migrate';
import { JobsRepo } from '../../apps/main/src/db/repositories/jobs';

describe('db schema + jobs repo', () => {
  let db: Database.Database;
  beforeEach(() => {
    db = new Database(':memory:');
    runMigrations(db);
  });

  it('inserts a job and retrieves it by id', () => {
    const repo = new JobsRepo(db);
    const id = repo.insert({ user_id: 1, url: 'https://boards.greenhouse.io/foo/jobs/1', source: 'paste' });
    const job = repo.getById(id);
    expect(job?.url).toBe('https://boards.greenhouse.io/foo/jobs/1');
    expect(job?.status).toBe('queued');
  });

  it('updates job status', () => {
    const repo = new JobsRepo(db);
    const id = repo.insert({ user_id: 1, url: 'https://x.com', source: 'paste' });
    repo.updateStatus(id, 'extracted');
    expect(repo.getById(id)?.status).toBe('extracted');
  });
});
```

- [ ] **Step 2.3: Run test — expect FAIL**

```bash
npm test -- db.test
```

Expected: "Cannot find module" or similar.

- [ ] **Step 2.4: `apps/main/src/db/schema.ts`**

```ts
export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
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
  source TEXT NOT NULL,         -- 'paste' | 'extension' | 'search'
  status TEXT NOT NULL DEFAULT 'queued',  -- queued|extracted|tailored|rendered|blocked|failed
  created_at INTEGER NOT NULL DEFAULT (strftime('%s','now'))
);

CREATE TABLE IF NOT EXISTS applications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id INTEGER NOT NULL REFERENCES jobs(id),
  resume_version_id INTEGER NOT NULL REFERENCES resume_versions(id),
  tailored_md TEXT NOT NULL,
  tailored_pdf_path TEXT,
  filled_fields_json TEXT,
  mode TEXT NOT NULL,            -- 'review' | 'auto'
  outcome TEXT,                  -- null until submitted
  submitted_at INTEGER
);

CREATE TABLE IF NOT EXISTS schema_version (version INTEGER PRIMARY KEY);
`;
```

- [ ] **Step 2.5: `apps/main/src/db/migrate.ts`**

```ts
import type { Database } from 'better-sqlite3';
import { SCHEMA_SQL } from './schema';

const CURRENT_VERSION = 1;

export function runMigrations(db: Database): void {
  db.exec(SCHEMA_SQL);
  const row = db.prepare('SELECT version FROM schema_version').get() as { version: number } | undefined;
  if (!row) {
    db.prepare('INSERT INTO schema_version (version) VALUES (?)').run(CURRENT_VERSION);
  } else if (row.version < CURRENT_VERSION) {
    // Future migrations go here, gated by version.
    db.prepare('UPDATE schema_version SET version = ?').run(CURRENT_VERSION);
  }
}
```

- [ ] **Step 2.6: `apps/main/src/db/client.ts`**

```ts
import Database from 'better-sqlite3';
import { app } from 'electron';
import path from 'node:path';
import { runMigrations } from './migrate';

let instance: Database.Database | null = null;

export function getDb(): Database.Database {
  if (instance) return instance;
  const userData = app.getPath('userData');
  const dbPath = path.join(userData, 'jobhunt.sqlite');
  instance = new Database(dbPath);
  instance.pragma('journal_mode = WAL');
  instance.pragma('foreign_keys = ON');
  runMigrations(instance);
  return instance;
}
```

- [ ] **Step 2.7: `apps/main/src/db/repositories/jobs.ts`**

```ts
import type { Database } from 'better-sqlite3';

export type JobStatus = 'queued' | 'extracted' | 'tailored' | 'rendered' | 'blocked' | 'failed';
export type JobSource = 'paste' | 'extension' | 'search';

export interface Job {
  id: number; user_id: number; url: string; title: string | null; company: string | null;
  jd_text: string | null; source: JobSource; status: JobStatus; created_at: number;
}

export interface NewJob { user_id: number; url: string; source: JobSource; }

export class JobsRepo {
  constructor(private db: Database) {}

  insert(job: NewJob): number {
    const info = this.db.prepare(
      `INSERT INTO jobs (user_id, url, source) VALUES (?, ?, ?)`
    ).run(job.user_id, job.url, job.source);
    return Number(info.lastInsertRowid);
  }

  getById(id: number): Job | undefined {
    return this.db.prepare('SELECT * FROM jobs WHERE id = ?').get(id) as Job | undefined;
  }

  listByUser(user_id: number): Job[] {
    return this.db.prepare('SELECT * FROM jobs WHERE user_id = ? ORDER BY created_at DESC').all(user_id) as Job[];
  }

  updateStatus(id: number, status: JobStatus): void {
    this.db.prepare('UPDATE jobs SET status = ? WHERE id = ?').run(status, id);
  }

  updateExtracted(id: number, fields: { title: string; company: string; jd_text: string }): void {
    this.db.prepare(
      'UPDATE jobs SET title = ?, company = ?, jd_text = ?, status = ? WHERE id = ?'
    ).run(fields.title, fields.company, fields.jd_text, 'extracted', id);
  }
}
```

- [ ] **Step 2.8: `apps/main/src/db/repositories/applications.ts`**

```ts
import type { Database } from 'better-sqlite3';

export interface Application {
  id: number; job_id: number; resume_version_id: number; tailored_md: string;
  tailored_pdf_path: string | null; filled_fields_json: string | null;
  mode: 'review' | 'auto'; outcome: string | null; submitted_at: number | null;
}

export interface NewApplication {
  job_id: number; resume_version_id: number; tailored_md: string;
  tailored_pdf_path: string; mode: 'review' | 'auto';
}

export class ApplicationsRepo {
  constructor(private db: Database) {}

  insert(a: NewApplication): number {
    const info = this.db.prepare(
      `INSERT INTO applications (job_id, resume_version_id, tailored_md, tailored_pdf_path, mode)
       VALUES (?, ?, ?, ?, ?)`
    ).run(a.job_id, a.resume_version_id, a.tailored_md, a.tailored_pdf_path, a.mode);
    return Number(info.lastInsertRowid);
  }

  getByJobId(job_id: number): Application | undefined {
    return this.db.prepare('SELECT * FROM applications WHERE job_id = ? ORDER BY id DESC LIMIT 1')
      .get(job_id) as Application | undefined;
  }
}
```

- [ ] **Step 2.9: `apps/main/src/db/repositories/resumes.ts`**

```ts
import type { Database } from 'better-sqlite3';

export interface ResumeVersion {
  id: number; user_id: number; base_md: string; all_skills_md: string; created_at: number;
}

export class ResumesRepo {
  constructor(private db: Database) {}

  getLatestByUser(user_id: number): ResumeVersion | undefined {
    return this.db.prepare(
      'SELECT * FROM resume_versions WHERE user_id = ? ORDER BY id DESC LIMIT 1'
    ).get(user_id) as ResumeVersion | undefined;
  }

  save(user_id: number, base_md: string, all_skills_md: string): number {
    const info = this.db.prepare(
      'INSERT INTO resume_versions (user_id, base_md, all_skills_md) VALUES (?, ?, ?)'
    ).run(user_id, base_md, all_skills_md);
    return Number(info.lastInsertRowid);
  }
}
```

- [ ] **Step 2.10: Run test — expect PASS**

```bash
npm test -- db.test
```

Expected: both tests pass.

- [ ] **Step 2.11: Commit**

```bash
git add -A && git commit -m "feat: add SQLite schema, migrations, and repositories"
```

---

### Task 3: Claude Agent SDK session with Max OAuth

**Files:**
- Create: `apps/main/src/agent/auth.ts`, `apps/main/src/agent/session.ts`
- Create: `tests/unit/agent-session.test.ts`

**Design note:** The primary path is the Claude Agent SDK's OAuth. If the published SDK doesn't expose this directly, the fallback is to spawn `claude` CLI in headless mode — that CLI already holds the user's Max credentials. This task implements the abstraction so either transport works behind the same interface.

- [ ] **Step 3.1: Install deps**

```bash
npm --workspace apps/main install @anthropic-ai/claude-agent-sdk keytar
```

(If `@anthropic-ai/claude-agent-sdk` is not yet public at impl time, use `@anthropic-ai/sdk` and plan the subprocess-CLI fallback.)

- [ ] **Step 3.2: `apps/main/src/agent/auth.ts`**

```ts
import keytar from 'keytar';
import { shell } from 'electron';

const SERVICE = 'jobhunt';
const ACCOUNT = 'claude-max-oauth';

export async function getStoredToken(): Promise<string | null> {
  return keytar.getPassword(SERVICE, ACCOUNT);
}

export async function setStoredToken(token: string): Promise<void> {
  await keytar.setPassword(SERVICE, ACCOUNT, token);
}

export async function clearStoredToken(): Promise<void> {
  await keytar.deletePassword(SERVICE, ACCOUNT);
}

/**
 * First-run OAuth. Opens the user's browser to the Anthropic authorize URL,
 * listens on a loopback port for the callback, stores the token.
 * Exact URLs/flow to be filled from the Claude Agent SDK docs at impl time.
 */
export async function runOAuthFlow(): Promise<string> {
  throw new Error('Implement using Claude Agent SDK OAuth helpers. If unavailable, delegate to the installed `claude` CLI via `claude login`.');
}
```

- [ ] **Step 3.3: `apps/main/src/agent/session.ts`** — transport-agnostic wrapper

```ts
import { getStoredToken } from './auth';

export interface AgentMessage { role: 'user' | 'assistant'; content: string; }
export interface AgentToolDef {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
  handler: (input: any) => Promise<any>;
}

export interface AgentSession {
  run(messages: AgentMessage[], tools: AgentToolDef[]): Promise<string>;
}

/**
 * Primary transport: Claude Agent SDK with OAuth token.
 * Falls back to a CLI-subprocess implementation if SDK OAuth unavailable.
 * For Phase 1a we define the interface; impl can start with a simple sdk-based
 * implementation. A null-object fake for tests lives below.
 */
export class ClaudeAgentSession implements AgentSession {
  constructor(private token: string) {}

  async run(messages: AgentMessage[], tools: AgentToolDef[]): Promise<string> {
    // TODO at impl time: call Claude Agent SDK with `this.token` (Max OAuth).
    // Implement tool loop: send messages + tool defs, handle tool_use by invoking handler,
    // feed tool_result back, until assistant emits terminal text.
    throw new Error('Not implemented — replace with actual SDK call.');
  }
}

export class FakeAgentSession implements AgentSession {
  constructor(private scripted: string) {}
  async run(): Promise<string> { return this.scripted; }
}

export async function createSession(): Promise<AgentSession> {
  const token = await getStoredToken();
  if (!token) throw new Error('Not authenticated. Run OAuth flow first.');
  return new ClaudeAgentSession(token);
}
```

- [ ] **Step 3.4: Write a smoke test that uses `FakeAgentSession`** — `tests/unit/agent-session.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { FakeAgentSession } from '../../apps/main/src/agent/session';

describe('FakeAgentSession', () => {
  it('returns scripted text', async () => {
    const s = new FakeAgentSession('hello world');
    const out = await s.run([], []);
    expect(out).toBe('hello world');
  });
});
```

- [ ] **Step 3.5: Run test — expect PASS**

```bash
npm test -- agent-session
```

- [ ] **Step 3.6: Commit**

```bash
git add -A && git commit -m "feat: Claude Agent session interface + keytar-backed token storage"
```

---

### Task 4: Playwright runner with persistent profile

**Files:**
- Create: `apps/main/src/browser/runner.ts`
- Create: `tests/integration/browser-runner.test.ts`

- [ ] **Step 4.1: Install Playwright**

```bash
npm --workspace apps/main install playwright
npx playwright install chromium
```

- [ ] **Step 4.2: `apps/main/src/browser/runner.ts`**

```ts
import { chromium, Browser, BrowserContext, Page } from 'playwright';
import { app } from 'electron';
import path from 'node:path';
import fs from 'node:fs';

let contextInstance: BrowserContext | null = null;

export async function getBrowserContext(): Promise<BrowserContext> {
  if (contextInstance) return contextInstance;
  const profileDir = path.join(app.getPath('userData'), 'chromium-profile');
  fs.mkdirSync(profileDir, { recursive: true });
  contextInstance = await chromium.launchPersistentContext(profileDir, {
    headless: false,
    viewport: { width: 1366, height: 900 },
  });
  return contextInstance;
}

export async function openPage(url: string): Promise<Page> {
  const ctx = await getBrowserContext();
  const page = await ctx.newPage();
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  return page;
}

export async function closeAll(): Promise<void> {
  await contextInstance?.close();
  contextInstance = null;
}
```

- [ ] **Step 4.3: Write integration test** — `tests/integration/browser-runner.test.ts`

```ts
import { test, expect } from '@playwright/test';
import { openPage, closeAll } from '../../apps/main/src/browser/runner';
import path from 'node:path';

test.afterAll(async () => { await closeAll(); });

test('opens a local fixture and extracts title', async () => {
  const fixturePath = 'file://' + path.resolve(__dirname, '../../fixtures/greenhouse-job-page.html');
  const page = await openPage(fixturePath);
  const title = await page.title();
  expect(title.length).toBeGreaterThan(0);
});
```

**Note:** `openPage` calls `app.getPath('userData')` which throws outside Electron. For Phase 1a, gate the Electron dep: if `app` is unavailable, fall back to `os.tmpdir()`. Update `runner.ts` to:

```ts
function userDataDir(): string {
  try { return require('electron').app.getPath('userData'); }
  catch { return require('node:os').tmpdir(); }
}
```

(Replace the `app.getPath(...)` line with `userDataDir()`.)

- [ ] **Step 4.4: Create a minimal fixture** — `fixtures/greenhouse-job-page.html`

```html
<!doctype html>
<html><head><title>Senior Software Engineer at Acme — Greenhouse</title></head>
<body>
  <h1 class="app-title">Senior Software Engineer</h1>
  <div class="company-name">Acme, Inc.</div>
  <div id="content">
    <p>We are looking for a senior engineer with Python, distributed systems, and...</p>
  </div>
</body></html>
```

- [ ] **Step 4.5: Configure Playwright test runner** — `playwright.config.ts`

```ts
import { defineConfig } from '@playwright/test';
export default defineConfig({
  testDir: './tests/integration',
  timeout: 30_000,
  use: { headless: true },
});
```

- [ ] **Step 4.6: Run integration test — expect PASS**

```bash
npm run test:integration
```

- [ ] **Step 4.7: Commit**

```bash
git add -A && git commit -m "feat: Playwright runner with persistent profile + fixture"
```

---

### Task 5: `read_page` agent tool — JD extraction

**Files:**
- Create: `apps/main/src/agent/tools/read-page.ts`
- Create: `tests/unit/read-page.test.ts`

- [ ] **Step 5.1: Write failing test** — `tests/unit/read-page.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { extractJobFromDom } from '../../apps/main/src/agent/tools/read-page';
import fs from 'node:fs';
import path from 'node:path';

describe('extractJobFromDom', () => {
  it('extracts title, company, and jd_text from a Greenhouse-like page', () => {
    const html = fs.readFileSync(path.join(__dirname, '../../fixtures/greenhouse-job-page.html'), 'utf8');
    const out = extractJobFromDom(html);
    expect(out.title).toContain('Senior Software Engineer');
    expect(out.company).toContain('Acme');
    expect(out.jd_text.toLowerCase()).toContain('python');
  });
});
```

- [ ] **Step 5.2: Run test — expect FAIL**

```bash
npm test -- read-page
```

- [ ] **Step 5.3: `apps/main/src/agent/tools/read-page.ts`**

```ts
import { parseHTML } from 'linkedom';
import type { Page } from 'playwright';
import type { AgentToolDef } from '../session';

export interface ExtractedJob {
  title: string;
  company: string;
  jd_text: string;
}

/** Pure DOM-parse extractor. Heuristics-based; agent can refine if confidence low. */
export function extractJobFromDom(html: string): ExtractedJob {
  const { document } = parseHTML(html);
  const title =
    document.querySelector('h1')?.textContent?.trim() ||
    document.title.split('—')[0]?.trim() ||
    '';
  const company =
    document.querySelector('.company-name')?.textContent?.trim() ||
    document.title.split('—')[1]?.split('at')?.[1]?.trim() ||
    '';
  const body =
    document.querySelector('#content')?.textContent?.trim() ||
    document.body.textContent?.trim() ||
    '';
  return { title, company, jd_text: body };
}

/** Agent tool wrapper: navigates with Playwright, passes DOM to extractor. */
export function makeReadPageTool(getPage: (url: string) => Promise<Page>): AgentToolDef {
  return {
    name: 'read_page',
    description: 'Fetch a job posting URL and extract title, company, and job description text.',
    input_schema: {
      type: 'object',
      properties: { url: { type: 'string' } },
      required: ['url'],
    },
    handler: async ({ url }: { url: string }) => {
      const page = await getPage(url);
      const html = await page.content();
      return extractJobFromDom(html);
    },
  };
}
```

- [ ] **Step 5.4: Install `linkedom`**

```bash
npm --workspace apps/main install linkedom
```

- [ ] **Step 5.5: Run test — expect PASS**

```bash
npm test -- read-page
```

- [ ] **Step 5.6: Commit**

```bash
git add -A && git commit -m "feat: read_page agent tool for JD extraction"
```

---

### Task 6: `tailor_resume` agent tool + `fabrication_guard`

**Files:**
- Create: `apps/main/src/agent/tools/tailor-resume.ts`
- Create: `apps/main/src/agent/tools/fabrication-guard.ts`
- Create: `tests/unit/tailor-resume.test.ts`
- Create: `tests/unit/fabrication-guard.test.ts`
- Create: `fixtures/base-resume.md`, `fixtures/all-skills.md`, `fixtures/sample-jd.txt`

- [ ] **Step 6.1: Write fabrication-guard tests first** — `tests/unit/fabrication-guard.test.ts`

```ts
import { describe, it, expect } from 'vitest';
import { checkFabrication } from '../../apps/main/src/agent/tools/fabrication-guard';

describe('checkFabrication', () => {
  const baseMd = `# Kris\nExperience: built a FastAPI backend at Acme. Used PostgreSQL.`;
  const skillsMd = `Python, FastAPI, PostgreSQL, React`;

  it('returns empty flagged list when tailored stays within known entities', () => {
    const tailoredMd = `# Kris\nBuilt a Python FastAPI backend at Acme on PostgreSQL.`;
    const res = checkFabrication(baseMd, skillsMd, tailoredMd);
    expect(res.flagged).toEqual([]);
  });

  it('flags an invented technology not in base or skills', () => {
    const tailoredMd = `# Kris\nBuilt a Kubernetes-native FastAPI backend at Acme.`;
    const res = checkFabrication(baseMd, skillsMd, tailoredMd);
    expect(res.flagged).toContain('Kubernetes');
  });

  it('flags an invented employer', () => {
    const tailoredMd = `# Kris\nBuilt a FastAPI backend at Google.`;
    const res = checkFabrication(baseMd, skillsMd, tailoredMd);
    expect(res.flagged).toContain('Google');
  });
});
```

- [ ] **Step 6.2: Run test — expect FAIL**

```bash
npm test -- fabrication-guard
```

- [ ] **Step 6.3: Implement `fabrication-guard.ts`**

```ts
/**
 * Flags any capitalized multi-letter token in `tailoredMd` that doesn't appear
 * in either `baseMd` or `allSkillsMd`. Crude but effective first line of defense.
 * Refined over time with a proper NER pass if needed.
 */
export interface FabricationReport { flagged: string[]; }

const STOPWORDS = new Set([
  'I', 'A', 'An', 'The', 'And', 'Or', 'But', 'For', 'With', 'To', 'In', 'On', 'At',
  'Of', 'By', 'As', 'Is', 'Was', 'Were', 'Be', 'Been', 'Kris', 'Experience',
  'Summary', 'Skills', 'Education', 'Projects', 'Built', 'Used', 'Led', 'Developed',
]);

export function checkFabrication(
  baseMd: string, allSkillsMd: string, tailoredMd: string
): FabricationReport {
  const known = new Set<string>();
  const tokenize = (s: string) =>
    s.match(/\b[A-Z][A-Za-z0-9+#.\-]{1,}/g) ?? [];

  for (const t of tokenize(baseMd)) known.add(t);
  for (const t of tokenize(allSkillsMd)) known.add(t);

  const flagged: string[] = [];
  const seenFlag = new Set<string>();
  for (const t of tokenize(tailoredMd)) {
    if (STOPWORDS.has(t)) continue;
    if (known.has(t)) continue;
    if (seenFlag.has(t)) continue;
    seenFlag.add(t);
    flagged.push(t);
  }
  return { flagged };
}
```

- [ ] **Step 6.4: Run test — expect PASS**

```bash
npm test -- fabrication-guard
```

- [ ] **Step 6.5: Fixtures** — `fixtures/base-resume.md`:

```markdown
# Kris Shroff

Computer Science student at NYIT. Senior year.

## Experience

**Software Engineering Intern** — Acme, Inc. (Summer 2025)
- Built a Python / FastAPI backend serving 2k RPS to React clients.
- Designed PostgreSQL schemas for financial transactions; cut p99 query time by 40%.
- Wrote integration tests in pytest.

## Projects

**ExpenseTracker** — Personal finance app (React + Node + Postgres).
**RoundRobinScheduler** — CPU scheduling simulator in C++.

## Skills

Python, JavaScript, TypeScript, React, Node.js, FastAPI, PostgreSQL, Git
```

`fixtures/all-skills.md`:
```
Python, Java, C++, JavaScript, TypeScript, React, Node.js, FastAPI, Flask, Django,
PostgreSQL, MySQL, SQLite, Redis, Docker, Git, pytest, Jest, AWS, Linux, Bash
```

`fixtures/sample-jd.txt`:
```
We're hiring a Backend Engineer to build Python services on PostgreSQL. You will
write pytest-based tests, design REST APIs, and work closely with the frontend
team. Experience with AWS and Docker is a plus.
```

- [ ] **Step 6.6: Write tailor-resume test** — `tests/unit/tailor-resume.test.ts`

```ts
import { describe, it, expect } from 'vitest';
import { tailorResume } from '../../apps/main/src/agent/tools/tailor-resume';
import { FakeAgentSession } from '../../apps/main/src/agent/session';
import fs from 'node:fs';
import path from 'node:path';

const F = (p: string) => fs.readFileSync(path.join(__dirname, '../../fixtures', p), 'utf8');

describe('tailorResume', () => {
  it('returns tailored markdown and a diff summary', async () => {
    const scripted = `# Kris Shroff\n\nBackend-leaning CS senior at NYIT.\n\n## Experience\n\n**Software Engineering Intern** — Acme, Inc. (Summer 2025)\n- Built a Python/FastAPI backend serving 2k RPS, tested with pytest.\n- Designed PostgreSQL schemas; reduced p99 query time by 40%.\n\n## Skills\nPython, FastAPI, PostgreSQL, pytest, Docker, AWS`;
    const session = new FakeAgentSession(JSON.stringify({ tailored_md: scripted }));
    const out = await tailorResume(session, {
      base_md: F('base-resume.md'),
      all_skills_md: F('all-skills.md'),
      jd_text: F('sample-jd.txt'),
    });
    expect(out.tailored_md).toContain('pytest');
    expect(out.tailored_md).toContain('PostgreSQL');
    expect(out.fabrication.flagged).toEqual([]);
  });

  it('surfaces fabrication warnings', async () => {
    const scripted = JSON.stringify({
      tailored_md: `# Kris\nBuilt a Kubernetes-native service at Google.`,
    });
    const session = new FakeAgentSession(scripted);
    const out = await tailorResume(session, {
      base_md: F('base-resume.md'),
      all_skills_md: F('all-skills.md'),
      jd_text: F('sample-jd.txt'),
    });
    expect(out.fabrication.flagged).toEqual(expect.arrayContaining(['Kubernetes', 'Google']));
  });
});
```

- [ ] **Step 6.7: Run test — expect FAIL**

- [ ] **Step 6.8: Implement `tailor-resume.ts`**

```ts
import { AgentSession } from '../session';
import { checkFabrication, FabricationReport } from './fabrication-guard';

export interface TailorInput { base_md: string; all_skills_md: string; jd_text: string; }
export interface TailorOutput { tailored_md: string; fabrication: FabricationReport; }

const SYSTEM = `You are a resume-tailoring assistant. Rewrite the user's base resume \
to emphasize experience relevant to the job description. Rules:\n\
- Reorder bullets by relevance.\n\
- Swap skill-section keywords to those from the JD, BUT ONLY if they appear in the \
user's master skills list.\n\
- Rewrite the one-line summary to align with the JD.\n\
- NEVER invent bullets, dates, employers, titles, numbers, or technologies.\n\
Respond with JSON: { "tailored_md": "..." }.`;

export async function tailorResume(session: AgentSession, input: TailorInput): Promise<TailorOutput> {
  const user = `<BASE_RESUME>\n${input.base_md}\n</BASE_RESUME>\n\n<ALL_SKILLS>\n${input.all_skills_md}\n</ALL_SKILLS>\n\n<JOB_DESCRIPTION>\n${input.jd_text}\n</JOB_DESCRIPTION>`;
  const raw = await session.run(
    [{ role: 'user', content: SYSTEM + '\n\n' + user }],
    []
  );
  const parsed = JSON.parse(raw) as { tailored_md: string };
  const fabrication = checkFabrication(input.base_md, input.all_skills_md, parsed.tailored_md);
  return { tailored_md: parsed.tailored_md, fabrication };
}
```

- [ ] **Step 6.9: Run test — expect PASS**

```bash
npm test -- tailor-resume
```

- [ ] **Step 6.10: Commit**

```bash
git add -A && git commit -m "feat: tailor_resume tool with fabrication guard"
```

---

### Task 7: Markdown → ATS-friendly PDF

**Files:**
- Create: `apps/main/src/browser/pdf.ts`
- Create: `tests/unit/pdf.test.ts`

- [ ] **Step 7.1: Install `marked` (Markdown → HTML)**

```bash
npm --workspace apps/main install marked
```

- [ ] **Step 7.2: Write test** — `tests/unit/pdf.test.ts`

```ts
import { describe, it, expect } from 'vitest';
import { renderResumeHtml } from '../../apps/main/src/browser/pdf';

describe('renderResumeHtml', () => {
  it('produces HTML with ATS-friendly single-column structure', () => {
    const md = `# Kris\n\n## Experience\n- Did a thing.`;
    const html = renderResumeHtml(md);
    expect(html).toContain('<h1>Kris</h1>');
    expect(html).toContain('<h2>Experience</h2>');
    expect(html).toContain('font-family');
    expect(html).not.toContain('<div class="column">'); // no multi-column layouts
  });
});
```

- [ ] **Step 7.3: Run test — expect FAIL**

- [ ] **Step 7.4: Implement `pdf.ts`**

```ts
import { marked } from 'marked';
import type { BrowserContext } from 'playwright';
import path from 'node:path';
import fs from 'node:fs/promises';

const ATS_CSS = `
  body { font-family: 'Helvetica', 'Arial', sans-serif; font-size: 11pt;
         color: #111; max-width: 7.5in; margin: 0.5in auto; line-height: 1.35; }
  h1 { font-size: 18pt; margin: 0 0 4px; }
  h2 { font-size: 13pt; border-bottom: 1px solid #999; padding-bottom: 2px; margin-top: 16px; }
  h3 { font-size: 11pt; margin: 8px 0 2px; }
  ul { margin: 4px 0 8px 20px; padding: 0; }
  li { margin: 2px 0; }
  p { margin: 4px 0; }
`;

/** Pure function: convert tailored Markdown to ATS-friendly HTML. */
export function renderResumeHtml(md: string): string {
  const body = marked.parse(md, { async: false }) as string;
  return `<!doctype html><html><head><meta charset="utf-8">
<style>${ATS_CSS}</style></head><body>${body}</body></html>`;
}

/** Uses Playwright to print HTML to PDF. Returns absolute PDF path. */
export async function renderResumePdf(
  context: BrowserContext, tailoredMd: string, outPath: string
): Promise<string> {
  const html = renderResumeHtml(tailoredMd);
  const page = await context.newPage();
  await page.setContent(html, { waitUntil: 'domcontentloaded' });
  await fs.mkdir(path.dirname(outPath), { recursive: true });
  await page.pdf({ path: outPath, format: 'Letter', margin: { top: '0.5in', bottom: '0.5in', left: '0.5in', right: '0.5in' }, printBackground: false });
  await page.close();
  return outPath;
}
```

- [ ] **Step 7.5: Run test — expect PASS**

- [ ] **Step 7.6: Commit**

```bash
git add -A && git commit -m "feat: Markdown -> ATS-friendly PDF renderer"
```

---

### Task 8: `apply-to-job` orchestration flow

**Files:**
- Create: `apps/main/src/flows/apply-to-job.ts`

- [ ] **Step 8.1: Implement `apply-to-job.ts`**

```ts
import { JobsRepo } from '../db/repositories/jobs';
import { ApplicationsRepo } from '../db/repositories/applications';
import { ResumesRepo } from '../db/repositories/resumes';
import { getBrowserContext, openPage } from '../browser/runner';
import { renderResumePdf } from '../browser/pdf';
import { extractJobFromDom } from '../agent/tools/read-page';
import { tailorResume } from '../agent/tools/tailor-resume';
import { AgentSession } from '../agent/session';
import type { Database } from 'better-sqlite3';
import path from 'node:path';
import { app } from 'electron';

export interface ApplyResult {
  job_id: number;
  application_id: number;
  pdf_path: string;
  fabrication_flags: string[];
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

  const job_id = jobs.insert({ user_id, url, source: 'paste' });

  const page = await openPage(url);
  const html = await page.content();
  const extracted = extractJobFromDom(html);
  jobs.updateExtracted(job_id, extracted);

  const resume = resumes.getLatestByUser(user_id);
  if (!resume) throw new Error('No resume on file. Save one in the editor first.');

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

  return {
    job_id,
    application_id,
    pdf_path: pdfPath,
    fabrication_flags: tailored.fabrication.flagged,
  };
}
```

- [ ] **Step 8.2: Register an IPC handler** — in `apps/main/src/ipc.ts` (create this file):

```ts
import { ipcMain } from 'electron';
import { getDb } from './db/client';
import { applyToJob } from './flows/apply-to-job';
import { createSession } from './agent/session';
import { JobsRepo } from './db/repositories/jobs';
import { ResumesRepo } from './db/repositories/resumes';

export function registerIpcHandlers(): void {
  ipcMain.handle('ping', () => 'pong');

  ipcMain.handle('resume:get', async () => {
    const db = getDb();
    return new ResumesRepo(db).getLatestByUser(1) ?? null;
  });

  ipcMain.handle('resume:save', async (_e, { base_md, all_skills_md }) => {
    const db = getDb();
    return new ResumesRepo(db).save(1, base_md, all_skills_md);
  });

  ipcMain.handle('job:list', async () => {
    const db = getDb();
    return new JobsRepo(db).listByUser(1);
  });

  ipcMain.handle('job:apply', async (_e, { url }: { url: string }) => {
    const db = getDb();
    const session = await createSession();
    return applyToJob({ db, session, user_id: 1, url });
  });
}
```

And in `apps/main/src/index.ts`, add a call to `registerIpcHandlers()` inside `app.whenReady().then(...)`. Seed a single user row on first launch (hardcoded `user_id = 1` for Phase 1a):

```ts
import { registerIpcHandlers } from './ipc';
import { getDb } from './db/client';

app.whenReady().then(() => {
  const db = getDb();
  db.prepare(`INSERT OR IGNORE INTO users (id, name, email) VALUES (1, 'Me', 'me@local')`).run();
  registerIpcHandlers();
  createMainWindow();
});
```

- [ ] **Step 8.3: Expand preload** — `apps/preload/src/index.ts`:

```ts
import { contextBridge, ipcRenderer } from 'electron';

const api = {
  ping: () => ipcRenderer.invoke('ping'),
  resume: {
    get: () => ipcRenderer.invoke('resume:get'),
    save: (data: { base_md: string; all_skills_md: string }) => ipcRenderer.invoke('resume:save', data),
  },
  job: {
    list: () => ipcRenderer.invoke('job:list'),
    apply: (url: string) => ipcRenderer.invoke('job:apply', { url }),
  },
};

contextBridge.exposeInMainWorld('jobhunt', api);
export type JobHuntApi = typeof api;
```

- [ ] **Step 8.4: Commit**

```bash
git add -A && git commit -m "feat: apply-to-job orchestration + IPC handlers"
```

---

### Task 9: React UI — Dashboard, Resume Editor, Job Detail

**Files:**
- Create: `apps/renderer/src/ipc.ts`
- Create: `apps/renderer/src/pages/Dashboard.tsx`, `apps/renderer/src/pages/ResumeEditor.tsx`, `apps/renderer/src/pages/JobDetail.tsx`
- Create: `apps/renderer/src/components/JobCard.tsx`, `apps/renderer/src/components/AddJobForm.tsx`, `apps/renderer/src/components/MarkdownEditor.tsx`
- Modify: `apps/renderer/src/App.tsx`

- [ ] **Step 9.1: Install CodeMirror**

```bash
npm --workspace apps/renderer install @uiw/react-codemirror @codemirror/lang-markdown
```

- [ ] **Step 9.2: `apps/renderer/src/ipc.ts`** — typed renderer-side wrapper

```ts
import type { JobHuntApi } from '@jobhunt/preload';

declare global { interface Window { jobhunt: JobHuntApi; } }

export const api: JobHuntApi = window.jobhunt;
```

(Adjust the import path if the preload package doesn't re-export the type; fallback is to define a matching interface here.)

- [ ] **Step 9.3: `MarkdownEditor.tsx`**

```tsx
import CodeMirror from '@uiw/react-codemirror';
import { markdown } from '@codemirror/lang-markdown';
import React from 'react';

export function MarkdownEditor(props: { value: string; onChange: (v: string) => void; height?: number }) {
  return <CodeMirror value={props.value} height={`${props.height ?? 400}px`}
    extensions={[markdown()]} onChange={props.onChange} />;
}
```

- [ ] **Step 9.4: `ResumeEditor.tsx`**

```tsx
import React, { useEffect, useState } from 'react';
import { MarkdownEditor } from '../components/MarkdownEditor';
import { api } from '../ipc';

export function ResumeEditor() {
  const [baseMd, setBaseMd] = useState('');
  const [allSkillsMd, setAllSkillsMd] = useState('');
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    api.resume.get().then(r => {
      if (r) { setBaseMd(r.base_md); setAllSkillsMd(r.all_skills_md); }
    });
  }, []);

  async function save() {
    await api.resume.save({ base_md: baseMd, all_skills_md: allSkillsMd });
    setSaved(true); setTimeout(() => setSaved(false), 1500);
  }

  return <div style={{ padding: 24 }}>
    <h2>Base Resume (Markdown)</h2>
    <MarkdownEditor value={baseMd} onChange={setBaseMd} height={400} />
    <h2 style={{ marginTop: 24 }}>All Skills (comma-separated or one per line)</h2>
    <MarkdownEditor value={allSkillsMd} onChange={setAllSkillsMd} height={160} />
    <button onClick={save} style={{ marginTop: 16 }}>Save</button>
    {saved && <span style={{ marginLeft: 12, color: 'green' }}>Saved</span>}
  </div>;
}
```

- [ ] **Step 9.5: `AddJobForm.tsx`**

```tsx
import React, { useState } from 'react';
import { api } from '../ipc';

export function AddJobForm(props: { onDone: () => void }) {
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setErr(null);
    try { await api.job.apply(url); setUrl(''); props.onDone(); }
    catch (e: any) { setErr(e.message ?? String(e)); }
    finally { setBusy(false); }
  }

  return <form onSubmit={submit} style={{ display: 'flex', gap: 8, marginBottom: 16 }}>
    <input value={url} onChange={e => setUrl(e.target.value)}
      placeholder="Paste job URL" style={{ flex: 1, padding: 8 }} required />
    <button type="submit" disabled={busy}>{busy ? 'Applying…' : 'Apply'}</button>
    {err && <div style={{ color: 'red' }}>{err}</div>}
  </form>;
}
```

- [ ] **Step 9.6: `JobCard.tsx`**

```tsx
import React from 'react';
import type { Job } from '../types';

export function JobCard(props: { job: Job; onOpen: (id: number) => void }) {
  const j = props.job;
  return <div onClick={() => props.onOpen(j.id)}
    style={{ border: '1px solid #ddd', padding: 12, borderRadius: 6, marginBottom: 8, cursor: 'pointer' }}>
    <div style={{ fontWeight: 600 }}>{j.title ?? '(extracting…)'}</div>
    <div style={{ color: '#666' }}>{j.company ?? ''}</div>
    <div style={{ fontSize: 12, color: '#999' }}>{j.status}</div>
  </div>;
}
```

And `apps/renderer/src/types.ts`:

```ts
export interface Job {
  id: number; user_id: number; url: string; title: string | null;
  company: string | null; jd_text: string | null; source: string; status: string; created_at: number;
}
```

- [ ] **Step 9.7: `Dashboard.tsx`**

```tsx
import React, { useEffect, useState } from 'react';
import { api } from '../ipc';
import { AddJobForm } from '../components/AddJobForm';
import { JobCard } from '../components/JobCard';
import type { Job } from '../types';

export function Dashboard(props: { onOpenJob: (id: number) => void }) {
  const [jobs, setJobs] = useState<Job[]>([]);
  const reload = () => api.job.list().then(setJobs);
  useEffect(() => { reload(); }, []);
  return <div style={{ padding: 24 }}>
    <h2>Jobs</h2>
    <AddJobForm onDone={reload} />
    {jobs.map(j => <JobCard key={j.id} job={j} onOpen={props.onOpenJob} />)}
  </div>;
}
```

- [ ] **Step 9.8: `JobDetail.tsx`** — reads application from DB (via new IPC `application:getByJob`)

Add to `apps/main/src/ipc.ts`:
```ts
import { ApplicationsRepo } from './db/repositories/applications';
// inside registerIpcHandlers:
ipcMain.handle('application:getByJob', async (_e, { job_id }: { job_id: number }) => {
  const db = getDb();
  return new ApplicationsRepo(db).getByJobId(job_id);
});
```

Add to `apps/preload/src/index.ts` under `api`:
```ts
application: {
  getByJob: (job_id: number) => ipcRenderer.invoke('application:getByJob', { job_id }),
},
```

Then `JobDetail.tsx`:
```tsx
import React, { useEffect, useState } from 'react';
import { api } from '../ipc';

export function JobDetail(props: { jobId: number; onBack: () => void }) {
  const [app, setApp] = useState<any>(null);
  useEffect(() => { api.application.getByJob(props.jobId).then(setApp); }, [props.jobId]);
  if (!app) return <div style={{ padding: 24 }}>Loading…</div>;
  return <div style={{ padding: 24 }}>
    <button onClick={props.onBack}>← Back</button>
    <h2>Tailored Resume</h2>
    <pre style={{ whiteSpace: 'pre-wrap', background: '#f7f7f7', padding: 16 }}>{app.tailored_md}</pre>
    <a href={`file://${app.tailored_pdf_path}`} target="_blank" rel="noreferrer">Open PDF</a>
  </div>;
}
```

- [ ] **Step 9.9: Update `App.tsx`** — simple router

```tsx
import React, { useState } from 'react';
import { Dashboard } from './pages/Dashboard';
import { ResumeEditor } from './pages/ResumeEditor';
import { JobDetail } from './pages/JobDetail';

type View = { name: 'dashboard' } | { name: 'resume' } | { name: 'job'; id: number };

export function App() {
  const [view, setView] = useState<View>({ name: 'dashboard' });
  return <div style={{ fontFamily: 'system-ui' }}>
    <nav style={{ padding: 12, borderBottom: '1px solid #eee', display: 'flex', gap: 16 }}>
      <strong>JobHunt</strong>
      <a href="#" onClick={e => { e.preventDefault(); setView({ name: 'dashboard' }); }}>Dashboard</a>
      <a href="#" onClick={e => { e.preventDefault(); setView({ name: 'resume' }); }}>Resume</a>
    </nav>
    {view.name === 'dashboard' && <Dashboard onOpenJob={id => setView({ name: 'job', id })} />}
    {view.name === 'resume' && <ResumeEditor />}
    {view.name === 'job' && <JobDetail jobId={view.id} onBack={() => setView({ name: 'dashboard' })} />}
  </div>;
}
```

- [ ] **Step 9.10: Run the app**

```bash
npm --workspace apps/preload run build
npm run dev
```

Expected: window opens; Resume tab lets you paste a resume + save; Dashboard lets you paste a URL; after apply, a job card appears and clicking it shows the tailored resume preview. (Will fail at the `createSession()` step unless OAuth is implemented, but the DB + UI flow works.)

- [ ] **Step 9.11: Commit**

```bash
git add -A && git commit -m "feat: renderer UI (dashboard, resume editor, job detail)"
```

---

### Task 10: End-to-end smoke test against local fixture

**Files:**
- Create: `tests/integration/apply-flow.test.ts`

- [ ] **Step 10.1: Write integration test**

```ts
import { test, expect } from '@playwright/test';
import Database from 'better-sqlite3';
import { runMigrations } from '../../apps/main/src/db/migrate';
import { applyToJob } from '../../apps/main/src/flows/apply-to-job';
import { FakeAgentSession } from '../../apps/main/src/agent/session';
import { ResumesRepo } from '../../apps/main/src/db/repositories/resumes';
import fs from 'node:fs';
import path from 'node:path';

test('apply-to-job E2E against local fixture', async () => {
  const db = new Database(':memory:');
  runMigrations(db);
  db.prepare(`INSERT INTO users (id, name, email) VALUES (1, 'Test', 't@t')`).run();

  const baseMd = fs.readFileSync(path.join(__dirname, '../../fixtures/base-resume.md'), 'utf8');
  const skillsMd = fs.readFileSync(path.join(__dirname, '../../fixtures/all-skills.md'), 'utf8');
  new ResumesRepo(db).save(1, baseMd, skillsMd);

  const scriptedTailored = JSON.stringify({
    tailored_md: baseMd.replace('Computer Science student', 'Backend-focused CS senior'),
  });
  const session = new FakeAgentSession(scriptedTailored);

  const fixtureUrl = 'file://' + path.resolve(__dirname, '../../fixtures/greenhouse-job-page.html');
  const res = await applyToJob({ db, session, user_id: 1, url: fixtureUrl });

  expect(res.application_id).toBeGreaterThan(0);
  expect(fs.existsSync(res.pdf_path)).toBe(true);
  expect(res.fabrication_flags).toEqual([]);
});
```

- [ ] **Step 10.2: Run**

```bash
npm run test:integration
```

Expected: PASS — test produces a real PDF file, no fabrication flags, application row written.

- [ ] **Step 10.3: Commit**

```bash
git add -A && git commit -m "test: E2E apply-to-job against local fixture"
```

---

### Task 11: Wire OAuth (the last piece before live Claude calls work)

This task completes auth so the app can actually talk to Claude against Max credits. Earlier tasks wrote the interface; this task fills it in.

**Files:**
- Modify: `apps/main/src/agent/session.ts`
- Modify: `apps/main/src/agent/auth.ts`
- Create: `apps/main/src/agent/cli-fallback.ts`

- [ ] **Step 11.1: Verify which transport is available**

```bash
# Check if the user has the Claude CLI installed (fallback path):
which claude
```

If `claude` is installed, the CLI-subprocess fallback is viable regardless of SDK status.

- [ ] **Step 11.2: Implement `cli-fallback.ts`** — spawn `claude` with `-p` (print) mode, pipe the prompt, read the response. This uses the user's existing Max-authed CLI:

```ts
import { spawn } from 'node:child_process';

export function runClaudeCli(prompt: string, timeoutMs = 120_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn('claude', ['-p', '--output-format', 'text'], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = ''; let err = '';
    const timer = setTimeout(() => { p.kill(); reject(new Error('claude CLI timeout')); }, timeoutMs);
    p.stdout.on('data', (d: Buffer) => { out += d.toString(); });
    p.stderr.on('data', (d: Buffer) => { err += d.toString(); });
    p.on('close', code => {
      clearTimeout(timer);
      if (code === 0) resolve(out.trim());
      else reject(new Error(`claude CLI exited ${code}: ${err}`));
    });
    p.stdin.write(prompt); p.stdin.end();
  });
}
```

- [ ] **Step 11.3: Replace `ClaudeAgentSession.run` with a CLI-backed implementation for Phase 1a** — in `apps/main/src/agent/session.ts`:

```ts
import { runClaudeCli } from './cli-fallback';

export class ClaudeAgentSession implements AgentSession {
  async run(messages: AgentMessage[], _tools: AgentToolDef[]): Promise<string> {
    // Phase 1a: no tools are called via the agent protocol (tailor_resume is a direct
    // call; read_page is orchestrator-driven). We just need a prompt-response channel.
    const prompt = messages.map(m => m.content).join('\n\n');
    return runClaudeCli(prompt);
  }
}

export async function createSession(): Promise<AgentSession> {
  return new ClaudeAgentSession();
}
```

Note: we drop the `token` constructor param since the CLI handles auth. Update `FakeAgentSession` imports in tests if needed. Delete the unused `getStoredToken` call for now; leave `auth.ts` with `keytar` wiring for Phase 1b when we add real tool-calling via the SDK.

- [ ] **Step 11.4: Confirm the CLI path works** — write a one-off script:

```ts
// apps/main/scripts/probe.ts (optional, don't commit)
import { createSession } from '../src/agent/session';
(async () => {
  const s = await createSession();
  console.log(await s.run([{ role: 'user', content: 'Reply with exactly the word PONG.' }], []));
})();
```

Run it via `tsx apps/main/scripts/probe.ts`. Expected: outputs `PONG`. Delete the script after verifying.

- [ ] **Step 11.5: Full manual smoke test** — with the app running (`npm run dev`):
  1. Save a resume in the Resume tab.
  2. Paste a real Greenhouse job URL in the Dashboard.
  3. Wait for the tailor pipeline to finish.
  4. Click the job → see the tailored resume text and open the PDF.

- [ ] **Step 11.6: Commit**

```bash
git add -A && git commit -m "feat: CLI-subprocess transport for Claude Max credits"
```

---

## Self-Review

### Spec coverage check

| Spec section | Covered by |
|---|---|
| Goal 1: paste URL → tailored + queued | Tasks 5, 6, 8, 9, 11 (autofill comes in 1b) |
| Goal 4: Max credits via OAuth | Tasks 3, 11 |
| Goal 5: local-only data | Tasks 2, 4, 7 (SQLite + profile + local PDFs) |
| Universal ATS via generic agent | Task 5 (DOM extract) — full form-fill is 1b |
| Review/auto modes | Deferred to 1b |
| Markdown source + light tailoring | Task 6 |
| Fabrication guard | Task 6 |
| Chrome extension + active search | Deferred to Phase 2 |
| Packaging / auto-update | Deferred to Phase 3 |

**Gaps within 1a:** none — every 1a-scope item has a task.

### Placeholder scan

- Task 3 has `throw new Error('Implement using Claude Agent SDK OAuth helpers...')`. Resolved in Task 11 by switching to the CLI-subprocess transport. Task 3 is explicitly a scaffold step; Task 11 does the real work.
- No "TBD" / "similar to above" / "add error handling" patterns.

### Type consistency

- `JobStatus` defined in `jobs.ts` repo; used consistently. `JobSource` likewise.
- `TailorInput`/`TailorOutput` types match between `tailor-resume.ts` and its test. Test only uses documented fields.
- `Job` renderer-side type mirrors the DB shape. (If they drift, a single source of truth in `apps/shared/` should be introduced in 1b.)
- `AgentSession.run` signature is consistent across `ClaudeAgentSession`, `FakeAgentSession`, and callers in `tailor-resume.ts`.

### Notes

- Tasks 1 and 9 have the heaviest scaffolding; an executing agent should **not** try to split them mid-task or the app won't boot. Each full task is a commit boundary.
- The `AgentSession` interface in Task 3 anticipates tools for Phase 1b. Those `tools` parameters are unused in 1a and that's intentional — the interface doesn't need to change between phases.
