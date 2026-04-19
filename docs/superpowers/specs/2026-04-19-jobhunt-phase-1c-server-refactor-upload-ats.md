# JobHunt Phase 1c — Local HTTP Server + Resume Upload + ATS Checker

- **Date:** 2026-04-19
- **Status:** Draft (awaiting user approval)
- **Builds on:** [Phase 1a walking skeleton](2026-04-17-jobhunt-desktop-app-design.md)

---

## Overview

Three cohesive changes that together make JobHunt useful day-to-day:

1. **Refactor the Electron main process into a local HTTP server** (Fastify on `127.0.0.1:3001`). The React renderer becomes a plain web app that talks to the server via `fetch`. Electron continues to wrap the local URL for a desktop feel, but the same server can be accessed from any browser on the machine's local network. Combined with Tailscale, this gives the user "access from anywhere" without leaving their Claude Max subscription.
2. **Resume upload.** Users drop a PDF or DOCX of their existing resume; JobHunt extracts the text, sends it to Claude Max via the local CLI, and parses it into clean Markdown that the editor loads for review.
3. **ATS checker.** After tailoring, JobHunt scores the tailored resume against the JD (keyword coverage, ATS-hostile formatting, missing sections) and surfaces the result on the Job Detail page.

All three keep the Phase 1a constraint: **every Claude call runs through the user's installed `claude` CLI, not an API key**.

## Goals

1. Run the full app (dashboard, resume editor, job detail) in any modern browser on the user's local network, fed by a single server process on their laptop.
2. First-time users can upload an existing PDF/DOCX resume in one step instead of typing Markdown from scratch.
3. Every tailored resume gets an ATS score (0–100) plus specific, actionable suggestions shown next to the markdown.
4. Zero ongoing cost. No API key, no Anthropic billing.
5. Tailscale (or any user-provided VPN) is the recommended way to access the server remotely. The server binds `0.0.0.0:3001` when opted-in, `127.0.0.1:3001` by default.

## Non-goals (still deferred)

- Form autofill + submit flow (Phase 1b).
- Chrome extension, active search (Phase 2).
- Packaging / auto-update / code signing (Phase 3).
- Multi-user / multi-tenant support.
- Exposure to the public internet without a VPN. The server MUST not bind to a public IP.

## Architecture changes

### Current (Phase 1a + 1b fixes)

```
┌── Electron ─────────────────────────────────────┐
│  Renderer (React, loaded from Vite or dist)     │
│    ↕ contextBridge (preload)                    │
│  Main (Node, IPC handlers)                      │
│    - SQLite                                     │
│    - Agent session (spawn `claude`)             │
│    - Playwright                                 │
└─────────────────────────────────────────────────┘
```

### Phase 1c

```
┌── Fastify HTTP server (Node) on :3001 ──────────┐
│  /api/*  JSON routes                            │
│  /uploads multipart file upload                 │
│  /*      static renderer bundle                 │
│                                                 │
│  - SQLite                                       │
│  - Agent session (spawn `claude`)               │
│  - Playwright                                   │
└─────────────────────────────────────────────────┘
           ↕ HTTP (fetch, JSON, multipart)
┌── React SPA ─────────────────────────────────────┐
│  served from the same server at /               │
│  runs in Electron BrowserWindow *or* any browser │
└──────────────────────────────────────────────────┘

Electron shell is optional — it just loads http://localhost:3001.
Without Electron, the same server is fully usable from any browser.
```

**Key simplifications vs. Phase 1a:**

- Drop `contextBridge` / preload-based IPC. The renderer becomes "just a web app."
- The Electron main process no longer owns business logic — it only manages the `BrowserWindow` and embeds the server. The server can also run as a standalone `node dist/server.js` with no Electron at all.

### Process topology

- **Server process** (`apps/server/`): Fastify + SQLite + agent + Playwright. Accepts HTTP requests on a chosen interface/port.
- **Electron wrapper** (`apps/main/`): thin shell that spawns the server as a child process (or embeds it), opens a `BrowserWindow` pointing at `http://127.0.0.1:3001`. Used for the "desktop app" experience when the user is physically at the machine.
- **Renderer** (`apps/renderer/`): unchanged React stack, but fetch-based client instead of `window.jobhunt`.

### Binding / access modes

Environment variable `JOBHUNT_BIND` (or command-line flag) controls the listen address:

- `JOBHUNT_BIND=127.0.0.1` (default) — localhost only. Desktop app only.
- `JOBHUNT_BIND=0.0.0.0` — all interfaces. Accessible over LAN and Tailscale.

Optional `JOBHUNT_TOKEN` env var — if set, every request must include a `Authorization: Bearer <token>` header. Simple shared-secret gate for when the server is LAN-reachable. Without it, anyone on the LAN can hit the server. The README will ship with guidance: "if you bind to 0.0.0.0, set a token or only run over a Tailscale interface."

## API surface (JSON over HTTP)

All routes prefix `/api/`. Content-Type `application/json` unless noted.

| Method | Path                          | Body / Query                               | Response                                        |
|--------|-------------------------------|--------------------------------------------|-------------------------------------------------|
| GET    | `/api/ping`                   | —                                          | `{ ok: true }`                                  |
| GET    | `/api/resume`                 | —                                          | `ResumeVersion` or `null`                       |
| PUT    | `/api/resume`                 | `{ base_md, all_skills_md }`               | `{ id }`                                        |
| POST   | `/api/resume/upload`          | multipart file (pdf/docx)                  | `{ base_md, all_skills_md }` (preview)          |
| GET    | `/api/jobs`                   | —                                          | `Job[]`                                         |
| POST   | `/api/jobs`                   | `{ url }`                                  | `ApplyResult` (includes job_id, app_id, pdf)    |
| GET    | `/api/applications/by-job/:id`| —                                          | `Application & { job, fabrication_flags, ats }` |
| POST   | `/api/applications/:id/open-pdf` | —                                        | `{ ok: true }` (Electron-only)                  |

**Streaming note.** The `POST /api/jobs` call takes ~30–60s. For v1 we return a single JSON response at the end. For a smoother UX later we can upgrade to SSE with progress events ("extracting", "tailoring", "rendering").

**Auth.** Optional bearer token as described above. Routes always enforce it if `JOBHUNT_TOKEN` is set.

## Resume upload

**User flow:**

1. On the Resume tab, a "Upload resume (PDF or DOCX)" drop zone sits above the Markdown editors.
2. User picks or drops a file.
3. Frontend `POST /api/resume/upload` (multipart).
4. Server:
   - Accepts `pdf` or `docx` (reject others with 415).
   - Extracts text with `pdf-parse` (PDF) or `mammoth` (DOCX).
   - Calls Claude Max via `claude -p` with a prompt: "Here's a résumé as plain text. Convert it to clean Markdown following this structure: `# Name`, `## Experience`, `## Projects`, `## Skills`. Preserve every fact exactly — dates, titles, employers, numbers. Do not invent, do not remove. Extract any skills mentioned anywhere into a comma-separated `all_skills` string." Returns structured JSON `{ base_md, all_skills_md }`.
   - Responds with the parsed result — NOT saved to the DB yet.
5. Frontend loads the returned `base_md` and `all_skills_md` into the editors. User reviews, then hits Save.

**Fidelity rules (reuse Phase 1a's approach):**

- The parse prompt is conservative: preserve all facts, no invention, no removal.
- Before the parsed data overwrites the editor, show a diff summary: "Detected X experiences, Y projects, Z skills."
- Users can always edit the Markdown by hand after the parse.

**Max file size:** 2 MB. Typical resume PDF is ~100 KB.

## ATS checker

**What it scores:**

- **Keyword coverage** — % of important JD terms present in the tailored resume.
- **ATS-hostile formatting** — multi-column layout, tables, images (detected via the Markdown → HTML step; tables and multi-column are easy signals).
- **Missing sections** — no email, no phone, no education, no consistent date formats.
- **Length / density** — too short (<200 words), too long (>2 pages roughly 600 words).

**Implementation:**

- New pure function + prompt `scoreAts({ tailored_md, jd_text })` returning `{ score, issues[], suggestions[] }`.
- Called inside `applyToJob` right after `tailorResume`. Stored on the `applications` row as JSON (`ats_json`, new column — schema v2 migration).
- Re-runnable from Job Detail via a "Rescore" button (useful if the user hand-edited the tailored markdown — though we don't yet persist edits in 1c).

**Display:**

- On Job Detail: score as a colored number (green ≥75, amber 50–74, red <50) + bulleted issues + numbered suggestions ranked by impact.
- On Dashboard job cards: a small score chip next to the status pill.

## Data model changes

Schema v2 adds one column to `applications`:

```sql
ALTER TABLE applications ADD COLUMN ats_json TEXT;
```

The existing migration runner handles the bump (see `apps/main/src/db/migrate.ts`). Existing rows get `NULL`, which the UI renders as "Not yet scored" with a button to compute it.

No changes to `jobs`, `resume_versions`, `users`, or `schema_version`.

## File / package structure changes

```
jobhunt/
├── apps/
│   ├── server/             # NEW — the Fastify HTTP server + business logic
│   │   ├── src/
│   │   │   ├── index.ts            # entry: reads env, starts server
│   │   │   ├── app.ts              # Fastify instance + routes
│   │   │   ├── routes/
│   │   │   │   ├── resume.ts       # GET/PUT /api/resume, POST /api/resume/upload
│   │   │   │   ├── jobs.ts         # GET/POST /api/jobs
│   │   │   │   ├── applications.ts # GET /api/applications/by-job/:id, open-pdf
│   │   │   ├── parsers/
│   │   │   │   ├── pdf.ts          # pdf-parse wrapper
│   │   │   │   ├── docx.ts         # mammoth wrapper
│   │   │   ├── ats/
│   │   │   │   └── score.ts        # Claude prompt + parse
│   │   │   ├── static.ts           # serves apps/renderer/dist
│   │   │   └── auth.ts             # optional bearer-token middleware
│   │   ├── package.json
│   │   └── tsconfig.json
│   │
│   ├── main/               # Electron wrapper — now much smaller
│   │   └── src/
│   │       ├── index.ts            # spawns server subprocess + creates BrowserWindow
│   │       └── window.ts           # unchanged
│   │
│   ├── preload/            # DELETE (no more IPC)
│   │
│   └── renderer/           # React SPA, unchanged structure
│       └── src/
│           ├── ipc.ts              # replaced with `api.ts` using fetch
│           └── ...                 # pages updated to use fetch-based api
```

**Migrated, not duplicated.** The existing `apps/main/src/{db,agent,browser,flows}` directories **move** to `apps/server/src/` with imports updated. The Electron main process only keeps window management.

## Testing

- Server tests: Fastify `.inject()` harness for all JSON routes. Unit tests for resume parser (pdf / docx fixtures in `fixtures/`).
- Integration test: end-to-end apply flow via HTTP (`fetch` from a test client to the in-process Fastify instance).
- Existing unit tests stay (tailor-resume, fabrication-guard, db, pdf, read-page).
- Existing Playwright integration test (`apply-flow.test.ts`) gets updated to call the orchestrator directly (no change) — it doesn't go through HTTP.
- New integration test: `resume-upload.test.ts` that POSTs a small PDF fixture and asserts a valid `{base_md, all_skills_md}` response via `FakeAgentSession`.

## Risks

1. **Running Playwright from the server while the user is on Tailscale.** The Chromium window will pop up on the *host* machine, not the user's remote device. In 1c this is fine — all Playwright use (JD extraction, PDF rendering) is headless. If Phase 1b adds autofill, we need a plan for "user needs to see the form" when the user is remote. Not a 1c problem.
2. **Claude call latency from a remote session.** When the user hits Apply from their phone via Tailscale, the Claude call still happens on the host Mac. Latency added by Tailscale is negligible. No architectural issue.
3. **Security.** Binding `0.0.0.0` without a token means anyone on the LAN can query. The README must make this clear. Default is `127.0.0.1`; opt-in to wider binding.
4. **PDF parsers' fidelity.** `pdf-parse` is good but can mangle multi-column layouts or ligatures. Recovery: user edits the Markdown after parse. Worst case, they retype — same as today.
5. **ATS scoring calibration.** The score is LLM-estimated. We document it as "guidance, not gospel." If hand-scored baselines become available later, we can benchmark.

## Open questions

None blocking. The server-refactor approach and Max-only constraint are locked in by user confirmation.
