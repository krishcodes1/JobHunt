# JobHunt Desktop App — Design

- **Date:** 2026-04-17
- **Status:** Draft (brainstorm output)
- **Author:** Kris Shroff

---

## Overview

A desktop app that helps a CS student (and friends) apply to jobs faster. For each job posting, the app tailors the user's resume to the job description, auto-fills the application form on whatever ATS the employer uses, and either (a) queues the filled application for a one-click human review or (b) submits automatically. Every Claude call is billed to the user's own Claude Max subscription via OAuth — no per-user API costs for the developer, and no shared server.

## Goals (v1)

1. Given a job URL (paste, Chrome extension click, or active-search hit), produce a tailored resume and a pre-filled application in under two minutes.
2. Work on any ATS: LinkedIn Easy Apply, Workday, Greenhouse, Lever, Ashby, Handshake, and arbitrary company career pages — via a generic Claude-driven form interpreter, not hardcoded per-site adapters.
3. Offer two modes, switchable per-session and per-job: **review queue** (default) and **full-auto**.
4. Route all Claude calls through the user's Claude Max subscription (OAuth flow used by `claude login`).
5. Keep every user's data (resume, application history, browser session) on their local machine.

## Non-goals (v1)

- Shared / multi-tenant hosting. Each user runs the app locally. Not negotiable — it's the only way to stay on Max credits.
- Cover letter generation. Deferred to v2.
- Heavy resume rewriting or fabricated content. Tailoring is **light only**.
- Mobile or web-only versions.

## Users & auth

Each user installs the app and on first launch goes through the same OAuth flow that `claude login` uses. Tokens are stored in the OS keychain via `keytar`. All Claude calls are routed through the Claude Agent SDK using those credentials, which bills against the user's Max subscription.

**Open verification at impl time:** whether the Claude Agent SDK directly exposes this OAuth path, or whether the app needs to shell out to the local `claude` CLI in headless mode. Both are viable; the decision is a small detail inside the orchestrator.

## Architecture

```
┌─────────────────────── Electron Desktop App ───────────────────────┐
│                                                                     │
│  ┌──────────────┐    IPC    ┌──────────────────────────────────┐   │
│  │  React UI    │◄─────────►│  Main Process (Orchestrator)     │   │
│  │  (Renderer)  │           │                                  │   │
│  └──────────────┘           │  ┌────────────────────────────┐  │   │
│                             │  │ Claude Agent SDK session   │  │   │
│                             │  │ (OAuth'd → Max credits)    │  │   │
│                             │  │  tools: tailor_resume,     │  │   │
│                             │  │  read_page, fill_form,     │  │   │
│                             │  │  submit (guarded)          │  │   │
│                             │  └──────────┬─────────────────┘  │   │
│                             │             │                    │   │
│                             │  ┌──────────▼─────────────────┐  │   │
│                             │  │ Playwright runner          │  │   │
│                             │  │ (persistent Chromium)      │  │   │
│                             │  └────────────────────────────┘  │   │
│                             │                                  │   │
│                             │  ┌────────────────────────────┐  │   │
│                             │  │ SQLite (local state)       │  │   │
│                             │  └────────────────────────────┘  │   │
│                             │                                  │   │
│                             │  ┌────────────────────────────┐  │   │
│                             │  │ Localhost WebSocket server │◄─┼───┼──┐
│                             │  │ (for Chrome extension)     │  │   │  │
│                             │  └────────────────────────────┘  │   │  │
│                             └──────────────────────────────────┘   │  │
└─────────────────────────────────────────────────────────────────────┘  │
                                                                         │
  ┌────────────────────────────────────────┐                             │
  │  Chrome Extension (separate build)     │─────────────────────────────┘
  │  "Queue in JobHunt" button on ATS      │     ws://127.0.0.1:PORT
  └────────────────────────────────────────┘
```

**Five cooperating pieces inside one Electron binary:**

1. **React UI (Renderer)** — dashboard, job queue, review screen, resume editor, settings.
2. **Main process (Orchestrator)** — owns the Agent SDK session, Playwright runner, SQLite connection, and WebSocket server. The only layer the UI talks to.
3. **Claude Agent SDK session** — OAuth'd to the user's Max account. Exposes a small, guarded toolset to the model.
4. **Playwright runner** — a persistent Chromium profile per user, window visible by default so the user can intervene.
5. **Localhost WebSocket server** — port-negotiated at startup, token-authed. Only the paired Chrome extension connects.

**One external piece:**

6. **Chrome extension** — injects a "Queue in JobHunt" button on known ATS pages and a toolbar popup for any page. Zero LLM calls; just sends `{url, title, scraped_jd_text?}` over the WebSocket.

## Core flow: apply to a job

1. **Job ingest** — URL arrives via paste, extension push, or active-search worker. A `jobs` row is created in `queued` state.
2. **JD extraction** — Playwright loads the URL. The agent extracts title, company, and JD text via DOM; falls back to a vision call on the screenshot if the DOM is hostile (SPA with no server-side HTML).
3. **Tailor** — agent runs `tailor_resume(base_md, jd_text)` → tailored Markdown + a diff vs. base. Rendered to an ATS-friendly PDF (simple Markdown → HTML → print-to-PDF pipeline; no LaTeX in v1).
4. **Open apply page** — Playwright navigates to the apply URL. If a login wall appears (LinkedIn, Workday), the visible browser window is surfaced; the user signs in once and credentials persist in the profile.
5. **Autofill loop** — agent iterates: DOM snapshot → identify next unfilled field → choose value (from tailored resume, user profile, or explicit question-bank answers) → type. Handles multi-page forms.
6. **Decision gate:**
   - **Review mode:** pause at the final Submit button. UI shows a screenshot of the filled form + structured JSON of filled fields + the resume diff. User approves, edits, or rejects.
   - **Full-auto mode:** submit immediately, unless a guardrail trips (below).
7. **Submit + log** — an `applications` row is written with outcome, PDF path, filled-field JSON, timestamp.

## Automation modes

- **Review queue is default.** Per-app and session-wide toggle for full-auto.
- **Full-auto always pauses on:**
  - Work-authorization / visa / veteran / disability questions (legally sensitive; the agent must never guess these).
  - Any free-text field where the agent's self-reported confidence is below threshold.
  - File uploads that aren't the tailored resume (e.g., "upload your transcript").
  - CAPTCHA or MFA challenges.
- **Circuit breaker:** 3 consecutive errors in full-auto mode halts the session and surfaces to the user.

## Resume tailoring rules

- **Source of truth:** `resume.md` (user-editable Markdown, stored in SQLite with version history).
- **Light tailoring only:**
  - Reorder bullets within a section by relevance to the JD.
  - Swap skill-section keywords, only if the keyword is present in a separate user-maintained `all_skills.md` master list.
  - Tweak the one-line summary at the top.
  - **Never** invent new bullets. **Never** change numbers, dates, employers, or titles.
- **Fabrication guard:** post-tailor, the output is diffed against the base. Any named entity (company, technology, metric) that appears in the tailored version but not in `base.md` or `all_skills.md` raises a warning and blocks auto-submit.
- The diff is stored on the `applications` row and surfaced in the review UI.

## Job discovery

- **Paste** — dashboard has a URL input; goes straight to ingest.
- **Chrome extension** — content script injects a floating "Queue in JobHunt" button on known ATS hosts (LinkedIn, Indeed, Greenhouse, Lever, Ashby, Workday) and a toolbar popup that works on any page. Click → WebSocket message to the desktop app.
- **Active search worker** — a scheduled Playwright job that logs into LinkedIn Jobs and Indeed with the user's profile and runs their saved filters (role, location, YoE, remote, etc.). Extracts job URLs, dedupes, enqueues. User-configurable interval; default every 4 hours.
  - Uses the user's own logged-in profile (this is a personal power tool, not a bulk bot). Rate-limited. Rotates nothing — behaves like a human clicking through search results.

## Data model (SQLite)

- `users`(id, name, email, max_oauth_token_encrypted, created_at)
- `resume_versions`(id, user_id, base_md, all_skills_md, created_at)
- `jobs`(id, user_id, url, title, company, jd_text, source, status, created_at)
- `applications`(id, job_id, resume_version_id, tailored_md, tailored_pdf_path, filled_fields_json, mode, outcome, submitted_at)
- `search_queries`(id, user_id, query_json, last_run_at)
- `field_mappings`(id, ats_host, field_selector, semantic_label) — learned once per ATS after user labels an unknown field.

## Error handling

- **Page load failures:** Playwright retries with exponential backoff up to 3 times, then parks the job as `blocked` with the failure reason.
- **Agent tool-call failures:** retried once; then surfaced to the UI as a review item.
- **Unidentifiable form field:** pause, show the user a screenshot with the field highlighted, ask them to label it. The mapping is saved to `field_mappings` for future forms on the same ATS.
- **Login walls:** display the Playwright window, let the user sign in manually; the profile persists the session.
- **Ambiguous Submit button:** never submit — always escalate.
- **Max credits exhausted:** surface Anthropic's 429, pause the queue, show a "rate-limited until X" banner.

## Testing strategy

- **Unit tests:** `tailor_resume` with golden-file inputs/outputs, plus explicit fabrication-guard assertions.
- **Integration tests:** the form filler against handwritten HTML fixtures modeled on Greenhouse, Lever, and a stripped-down Workday page.
- **E2E smoke tests:** one real test job posting per major ATS, run manually before releases.
- **Agent evals:** a small fixture set of `(JD, base_resume)` → expected characteristics of the tailored output (keyword density, preserved facts, no fabrications).

## Packaging and distribution

- `electron-builder` → `.dmg` (macOS, signed + notarized), `.exe` (Windows), `.AppImage` (Linux).
- Bundled Chromium via Playwright accounts for the bulk of the ~250 MB app size.
- First-run flow: welcome → OAuth to Claude Max → paste master resume → done.
- Updates via `electron-updater` against a GitHub Releases feed.
- **v1 ship target: macOS only.** Windows and Linux follow once the app is stable.

## Out of scope for v1

- Cover letter generation (v2).
- Interview scheduling, recruiter-email drafting (v2).
- Analytics dashboards on application outcomes (v2).
- Team / collaboration features — each user is fully isolated.
- Windows and Linux builds (v2).

## Risks and open questions

1. **Claude Agent SDK OAuth to Max.** Confirmed feasible in principle (Claude Code is built on the Agent SDK and uses Max credits), but the exact SDK surface to use must be verified at implementation time. Fallback: shell out to the user's local `claude` CLI in headless mode.
2. **LinkedIn anti-bot.** Active search against LinkedIn is the most fragile surface. Mitigated by using the user's real logged-in profile with low rate. If it breaks, degrade to Indeed + manual URL paste.
3. **Generic form-filling latency.** ~30–60 seconds per form is expected for Claude-driven autofill. Acceptable for v1; if painful, add fast-path adapters for the top 3 ATSs.
4. **Legal / TOS.** Most ATSs' terms of service arguably prohibit automated actions even on your own account. The user accepts this risk as this is a personal tool. No public distribution beyond friends.
