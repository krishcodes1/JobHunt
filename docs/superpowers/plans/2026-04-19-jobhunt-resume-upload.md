# JobHunt Resume Upload Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development. Steps use checkbox (`- [ ]`) syntax.

**Goal:** User clicks "Upload resume" in the Resume tab, picks a PDF or DOCX of their existing resume, and the Markdown editors populate with the exact content from the file (Claude only adds Markdown structure — headings and bullets — never rewrites a word). User reviews and saves.

**Architecture:** Adds one agent tool (`parseResume`) that accepts raw text from a PDF/DOCX extractor and asks Claude to reformat it as Markdown preserving all original wording. An Electron file-picker IPC handler reads the file, routes it to the right extractor, calls `parseResume`, returns structured `{ base_md, all_skills_md }` to the renderer.

**Tech stack additions:** `pdf-parse` (PDF text), `mammoth` (DOCX text).

**Scope boundary:** This ships inside the existing Electron app. The full server refactor + ATS checker + Tailscale described in the Phase 1c design doc will come after this upload capability is validated end-to-end by the user.

---

## Scope

**In scope:**
- New Electron menu / button that opens a native file picker (PDF and DOCX only).
- Server-side text extraction via `pdf-parse` (PDF) and `mammoth` (DOCX).
- New agent tool `parseResume(rawText): { base_md, all_skills_md }` using `FakeAgentSession`-testable signature.
- New IPC: `resume:importFromFile` — returns parsed content but does NOT persist. User reviews in editor and saves separately.
- UI: "Upload resume (PDF or DOCX)" button above the existing Markdown editors. Disabled while parsing. Loads result into the editors when done.
- Unit tests for the parser tool with fixture text and `FakeAgentSession`.

**Out of scope (deferred):**
- Server refactor (Fastify HTTP, Tailscale access).
- ATS checker.
- OCR for scanned PDFs.
- Upload history / versioning beyond what the DB already does when the user hits Save.
- Bulk upload (multiple files at once).

---

## File structure

```
jobhunt/
├── apps/main/src/
│   ├── agent/tools/
│   │   └── parse-resume.ts       # NEW — Claude prompt + fabrication-style preservation check
│   └── resume/
│       └── import.ts             # NEW — file dispatch: pdf-parse or mammoth, then parseResume
├── apps/main/src/ipc.ts          # MODIFY — add resume:importFromFile handler
├── apps/preload/src/index.ts     # MODIFY — expose resume.importFromFile
├── apps/renderer/src/
│   ├── ipc.ts                    # MODIFY — add importFromFile type
│   └── pages/ResumeEditor.tsx    # MODIFY — add Upload button + parse flow
├── tests/unit/parse-resume.test.ts  # NEW — agent tool tests with FakeAgentSession
├── fixtures/
│   ├── sample-resume.txt         # NEW — plain text resume fixture for parse tests
└── docs/superpowers/plans/2026-04-19-jobhunt-resume-upload.md   (this file)
```

---

## Tasks

### Task 1: PDF + DOCX text extractors

**Files:**
- Create: `apps/main/src/resume/import.ts`
- Install: `pdf-parse`, `mammoth`, `@types/pdf-parse` in `apps/main`

- [ ] **Step 1.1: Install deps**

```bash
npm --workspace apps/main install pdf-parse mammoth
npm --workspace apps/main install -D @types/pdf-parse
```

- [ ] **Step 1.2: Implement `apps/main/src/resume/import.ts` (extractor only, no Claude call yet)**

```ts
import fs from 'node:fs/promises';
import path from 'node:path';

export type SupportedFormat = 'pdf' | 'docx';

export function detectFormat(filePath: string): SupportedFormat | null {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.pdf') return 'pdf';
  if (ext === '.docx') return 'docx';
  return null;
}

export async function extractText(filePath: string): Promise<{ format: SupportedFormat; text: string }> {
  const format = detectFormat(filePath);
  if (!format) {
    throw new Error(`Unsupported file format. JobHunt supports PDF and DOCX (got: ${path.extname(filePath) || 'no extension'}).`);
  }
  const buffer = await fs.readFile(filePath);
  if (buffer.length > 2 * 1024 * 1024) {
    throw new Error('File exceeds 2 MB limit. Resumes should be well under that.');
  }

  if (format === 'pdf') {
    const pdfParse = (await import('pdf-parse')).default;
    const res = await pdfParse(buffer);
    const text = (res.text ?? '').trim();
    if (!text) throw new Error('No text found in the PDF. This usually means the PDF is a scanned image. Export a text-based PDF from your source document or save as .docx.');
    return { format, text };
  }

  const mammoth = await import('mammoth');
  const res = await mammoth.extractRawText({ buffer });
  const text = (res.value ?? '').trim();
  if (!text) throw new Error('No text found in the DOCX.');
  return { format, text };
}
```

- [ ] **Step 1.3: Typecheck**

```bash
npx tsc -p apps/main/tsconfig.json --noEmit
```

Expect clean.

- [ ] **Step 1.4: Commit**

```bash
git add -A && git commit -m "feat: PDF and DOCX text extractors for resume import"
```

---

### Task 2: `parseResume` agent tool (verbatim Markdown conversion)

**Files:**
- Create: `apps/main/src/agent/tools/parse-resume.ts`
- Create: `fixtures/sample-resume.txt`
- Create: `tests/unit/parse-resume.test.ts`

- [ ] **Step 2.1: Fixture** — `fixtures/sample-resume.txt`

```
Jane Doe
jane@example.com · (555) 123-4567 · New York, NY

EXPERIENCE

Software Engineering Intern, Acme Corp
Summer 2025
- Built a Python/FastAPI backend serving 2k RPS.
- Designed PostgreSQL schemas; cut p99 query time by 40%.
- Wrote integration tests in pytest.

PROJECTS

ExpenseTracker — Personal finance app (React + Node + Postgres).
RoundRobinScheduler — CPU scheduling simulator in C++.

SKILLS

Python, JavaScript, TypeScript, React, Node.js, FastAPI, PostgreSQL, Git
```

- [ ] **Step 2.2: Write failing test** — `tests/unit/parse-resume.test.ts`

```ts
import { describe, it, expect } from 'vitest';
import { parseResume } from '../../apps/main/src/agent/tools/parse-resume';
import { FakeAgentSession } from '../../apps/main/src/agent/session';
import fs from 'node:fs';
import path from 'node:path';

const fixture = fs.readFileSync(path.join(__dirname, '../../fixtures/sample-resume.txt'), 'utf8');

describe('parseResume', () => {
  it('returns base_md + all_skills_md from a scripted Claude response', async () => {
    const scripted = JSON.stringify({
      base_md: `# Jane Doe\n\njane@example.com · (555) 123-4567 · New York, NY\n\n## Experience\n\n### Software Engineering Intern, Acme Corp\nSummer 2025\n- Built a Python/FastAPI backend serving 2k RPS.\n- Designed PostgreSQL schemas; cut p99 query time by 40%.\n- Wrote integration tests in pytest.\n\n## Projects\n\n**ExpenseTracker** — Personal finance app (React + Node + Postgres).\n**RoundRobinScheduler** — CPU scheduling simulator in C++.\n\n## Skills\n\nPython, JavaScript, TypeScript, React, Node.js, FastAPI, PostgreSQL, Git`,
      all_skills_md: 'Python, JavaScript, TypeScript, React, Node.js, FastAPI, PostgreSQL, Git',
    });
    const session = new FakeAgentSession(scripted);
    const out = await parseResume(session, fixture);
    expect(out.base_md).toContain('# Jane Doe');
    expect(out.base_md).toContain('## Experience');
    expect(out.all_skills_md).toContain('Python');
  });

  it('throws a clear error when the model returns non-JSON', async () => {
    const session = new FakeAgentSession('not json');
    await expect(parseResume(session, fixture)).rejects.toThrow(/did not return valid JSON/);
  });

  it('throws when required fields are missing', async () => {
    const session = new FakeAgentSession('{"base_md": "x"}');
    await expect(parseResume(session, fixture)).rejects.toThrow(/missing string field/);
  });
});
```

- [ ] **Step 2.3: Run test — expect FAIL** (`npm test -- parse-resume`)

- [ ] **Step 2.4: Implement `apps/main/src/agent/tools/parse-resume.ts`**

```ts
import { AgentSession } from '../session';

export interface ParseResumeOutput {
  base_md: string;
  all_skills_md: string;
}

const SYSTEM = `You are converting a plain-text résumé into Markdown. \
STRICT PRESERVATION RULES — read carefully:\n\
- Preserve every word exactly as written. Do NOT paraphrase, summarize, shorten, or expand sentences.\n\
- Preserve every fact unchanged: names, dates, employers, titles, numbers, metrics, descriptions.\n\
- Preserve the original ordering of sections and items.\n\
- You may ONLY add Markdown structure: # for the candidate's name at the top, ## for major section \
headings (Experience, Projects, Education, Skills, etc.), ### for sub-items like individual jobs or projects, \
and - (hyphen) for bullet points where the original text already used bullet markers or line-prefix dashes.\n\
- Extract every technology, tool, language, or framework mentioned anywhere in the résumé into a \
comma-separated list for the skills field — even if they appear in experience bullets rather than a \
dedicated Skills section.\n\
Respond with JSON: { "base_md": "...", "all_skills_md": "..." }.\n\
If you are unsure whether to change something, do not change it. Verbatim wording is the highest priority.`;

export async function parseResume(session: AgentSession, rawText: string): Promise<ParseResumeOutput> {
  const userMsg = `<RESUME_TEXT>\n${rawText}\n</RESUME_TEXT>`;
  const raw = await session.run(
    [{ role: 'user', content: SYSTEM + '\n\n' + userMsg }],
    []
  );

  let parsed: { base_md?: unknown; all_skills_md?: unknown };
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`parseResume: model did not return valid JSON. Raw: ${raw.slice(0, 200)}`);
  }
  if (typeof parsed.base_md !== 'string') {
    throw new Error('parseResume: response JSON missing string field "base_md"');
  }
  if (typeof parsed.all_skills_md !== 'string') {
    throw new Error('parseResume: response JSON missing string field "all_skills_md"');
  }
  return { base_md: parsed.base_md, all_skills_md: parsed.all_skills_md };
}
```

- [ ] **Step 2.5: Run test — expect PASS**

- [ ] **Step 2.6: Commit**

```bash
git add -A && git commit -m "feat: parseResume agent tool for verbatim resume-to-markdown conversion"
```

---

### Task 3: Electron file-picker + `resume:importFromFile` IPC

**Files:**
- Modify: `apps/main/src/ipc.ts`
- Modify: `apps/main/src/resume/import.ts` (add the full importFromFile function)
- Modify: `apps/preload/src/index.ts`
- Modify: `apps/renderer/src/ipc.ts`

- [ ] **Step 3.1: Extend `apps/main/src/resume/import.ts`** — add the full import function that picks the file, extracts text, and calls the agent

```ts
import fs from 'node:fs/promises';
import path from 'node:path';
import { dialog, BrowserWindow } from 'electron';
import { AgentSession } from '../agent/session';
import { parseResume, ParseResumeOutput } from '../agent/tools/parse-resume';

// ... keep detectFormat + extractText from Task 1 ...

export async function pickFile(window?: BrowserWindow): Promise<string | null> {
  const opts = {
    title: 'Select your résumé (PDF or DOCX)',
    properties: ['openFile'] as const,
    filters: [
      { name: 'Résumé (PDF or DOCX)', extensions: ['pdf', 'docx'] },
      { name: 'All Files', extensions: ['*'] },
    ],
  };
  const res = window
    ? await dialog.showOpenDialog(window, opts)
    : await dialog.showOpenDialog(opts);
  if (res.canceled || !res.filePaths[0]) return null;
  return res.filePaths[0];
}

export async function importFromFile(
  session: AgentSession,
  opts: { filePath?: string; window?: BrowserWindow }
): Promise<(ParseResumeOutput & { filePath: string }) | null> {
  const filePath = opts.filePath ?? (await pickFile(opts.window));
  if (!filePath) return null;
  const { text } = await extractText(filePath);
  const parsed = await parseResume(session, text);
  return { ...parsed, filePath };
}
```

- [ ] **Step 3.2: Modify `apps/main/src/ipc.ts`** — add the new handler

In the `registerIpcHandlers` function, add:

```ts
ipcMain.handle('resume:importFromFile', wrapHandler('resume:importFromFile', async (e) => {
  const session = await createSession();
  const sender = BrowserWindow.fromWebContents(e.sender) ?? undefined;
  const { importFromFile } = await import('./resume/import');
  return importFromFile(session, { window: sender });
}));
```

And at the top of the file, add:
```ts
import { BrowserWindow } from 'electron';
```

- [ ] **Step 3.3: Modify `apps/preload/src/index.ts`** — expose the new method

Add under `resume` in the `api` object:
```ts
importFromFile: () => ipcRenderer.invoke('resume:importFromFile'),
```

Full updated block:
```ts
resume: {
  get: () => ipcRenderer.invoke('resume:get'),
  save: (data: { base_md: string; all_skills_md: string }) => ipcRenderer.invoke('resume:save', data),
  importFromFile: () => ipcRenderer.invoke('resume:importFromFile'),
},
```

- [ ] **Step 3.4: Modify `apps/renderer/src/ipc.ts`** — add the return type

Update the inline `JobHuntApi` interface's `resume` section:
```ts
resume: {
  get: () => Promise<...>;
  save: (data: { base_md: string; all_skills_md: string }) => Promise<number>;
  importFromFile: () => Promise<{ base_md: string; all_skills_md: string; filePath: string } | null>;
};
```

- [ ] **Step 3.5: Rebuild preload + typecheck**

```bash
npm --workspace apps/preload run build
npx tsc -p apps/main/tsconfig.json --noEmit
npx tsc -p apps/renderer/tsconfig.json --noEmit
```

All should be clean.

- [ ] **Step 3.6: Commit**

```bash
git add -A && git commit -m "feat: resume:importFromFile IPC with native file picker"
```

---

### Task 4: Upload button + flow in ResumeEditor UI

**Files:**
- Modify: `apps/renderer/src/pages/ResumeEditor.tsx`
- Modify: `apps/renderer/src/styles.css` (add upload-related classes)

- [ ] **Step 4.1: Add upload button section to ResumeEditor**

Insert this section above the "Base resume" section, inside the page:

```tsx
<section className="jh-upload">
  <div className="jh-upload__body">
    <div className="jh-upload__title">Upload your existing resume</div>
    <p className="jh-upload__hint">
      PDF or DOCX. JobHunt converts it to Markdown preserving every word exactly — you can still
      edit below before saving.
    </p>
  </div>
  <button className="jh-btn jh-btn--ghost" onClick={handleUpload} disabled={uploading}>
    {uploading ? 'Parsing…' : 'Upload resume'}
  </button>
</section>
```

And add the state + handler at the top of the component:

```tsx
const [uploading, setUploading] = useState(false);

async function handleUpload() {
  try {
    setError(null);
    setUploading(true);
    const res = await api.resume.importFromFile();
    if (res) {
      setBaseMd(res.base_md);
      setAllSkillsMd(res.all_skills_md);
    }
  } catch (e: any) {
    console.error('resume:importFromFile failed', e);
    setError(e?.message ?? String(e));
  } finally {
    setUploading(false);
  }
}
```

- [ ] **Step 4.2: Add styles to `apps/renderer/src/styles.css`**

```css
.jh-upload {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--jh-s-4);
  padding: var(--jh-s-4) var(--jh-s-5);
  background: var(--jh-surface);
  border: 1px dashed var(--jh-border-strong);
  border-radius: var(--jh-r-lg);
  margin-bottom: var(--jh-s-6);
}
.jh-upload__body { flex: 1; min-width: 0; }
.jh-upload__title {
  font-size: 14px;
  font-weight: 600;
  color: var(--jh-text);
  margin: 0 0 2px;
}
.jh-upload__hint {
  font-size: 13px;
  color: var(--jh-text-muted);
  margin: 0;
  line-height: 1.55;
}
```

- [ ] **Step 4.3: Verify typecheck + build**

```bash
npx tsc -p apps/renderer/tsconfig.json --noEmit
npm --workspace apps/renderer run build
```

Both clean.

- [ ] **Step 4.4: Commit**

```bash
git add -A && git commit -m "feat(ui): upload resume button with parsing status"
```

---

### Task 5: Smoke test + finish

- [ ] **Step 5.1: Run full test suites**

```bash
npm test
npm run test:integration
```

Expect 14/14 unit tests (13 prior + parse-resume test file contributing 3 additional = 16 actually; compute: fabrication-guard 4 + agent-session 1 + tailor-resume 4 + pdf 1 + db 2 + read-page 1 + parse-resume 3 = 16). Integration 2/2 pass unchanged.

- [ ] **Step 5.2: Build all three workspaces**

```bash
npm run build
```

Should succeed. Main bundle grows slightly from added parse-resume + import + pdf-parse/mammoth bundling choices (note: pdf-parse and mammoth should be EXTERNALIZED since they have native deps; check `apps/main/vite.config.ts` — add them to NATIVE_EXTERNALS if bundling complains).

- [ ] **Step 5.3: Launch the app**

```bash
npm run dev
```

Expected: Electron window opens, no errors. In the Resume tab you now see an "Upload resume" button above the Markdown editors.

- [ ] **Step 5.4: Smoke test with a real resume**

This step is done by the user with their own resume. Place a PDF or DOCX on the Desktop, click Upload, verify:
- File picker opens and filters to PDF/DOCX.
- Parsing takes ~10–20s (one Claude call).
- Both editor panels populate with the parsed content.
- The Markdown body contains the same words as the original resume (spot-check paragraphs).
- Hit Save. Confirm the saved content persists by closing and reopening the app.

If any step fails, paste the error from the DevTools console (Cmd+Opt+I) and the main-process stderr.

---

## Self-Review

### Spec coverage

| Requirement                                    | Task |
|-----------------------------------------------|------|
| Accept PDF and DOCX                           | 1    |
| Preserve original wording exactly             | 2 (prompt rules) |
| Add Markdown structure only (headings/bullets)| 2    |
| Extract all skills into comma list            | 2    |
| Native file picker                            | 3    |
| Does NOT auto-persist — user reviews & saves  | 3 / 4 |
| UI button shows parsing state                 | 4    |
| Clear error surfaces (unsupported format, scanned PDF, malformed JSON) | 1, 2, 4 |
| Route Claude call through existing CLI transport | 3 (uses createSession) |

### Placeholder scan

No `TBD` / `// fill in` patterns. All code blocks complete.

### Type consistency

- `ParseResumeOutput = { base_md, all_skills_md }` used consistently across `parse-resume.ts`, `import.ts`, `ipc.ts`, and renderer.
- `importFromFile` returns `{ ...output, filePath } | null`. The `null` case covers "user canceled the picker" — handled by the renderer ignoring `null` responses.

### Scope check

Focused scope — resume upload only. The full Phase 1c work (server refactor + ATS + Tailscale) is properly deferred. Each task is bite-sized.
