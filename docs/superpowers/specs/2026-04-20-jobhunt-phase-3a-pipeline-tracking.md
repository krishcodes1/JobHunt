# JobHunt Phase 3a — Pipeline Tracking + Optional Notion Mirror

- **Date:** 2026-04-20
- **Status:** Draft (awaiting user approval)
- **Builds on:** [Phase 1b auto-apply](2026-04-19-jobhunt-phase-1b-auto-apply.md), [Phase 1c server refactor](2026-04-19-jobhunt-phase-1c-server-refactor-upload-ats.md)
- **Precedes:** Phase 3b (calendar integration + Gmail-driven auto-updates)

---

## Overview

Today JobHunt tracks whether an application was *submitted*. That's one dimension: did we get the form through the door? But job searches live and die on the *other* dimension — where each submitted application sits in the hiring pipeline. Phase 3a adds a user-controlled pipeline tracker (`applied → response → phone_screen → interview_onsite → offer → rejected | ghosted`) that sits on top of the existing `jobs.status` apply-flow, plus a one-way optional mirror into a Notion database so the user can check pipeline state from a phone or a browser on a different machine without leaving JobHunt's local-first model.

## Goals

1. Every submitted application carries a user-editable pipeline state — set from the job card and Job Detail page.
2. Pipeline state lives alongside the existing `jobs.status`, not in place of it. The apply-flow dimension and the tracker dimension never collide.
3. Users can group the Applications list by pipeline state, so "who owes me a response?" and "where are my live interviews?" are one click away.
4. Optional: pipeline data mirrors to a user-owned Notion database on every change, one-way, using a user-supplied integration token. Opt-in, clearly scoped, and doesn't leak resumes or form contents.

## Non-goals

- **Calendar integration.** Phone-screen/onsite calendar pulls are Phase 3b.
- **Email-driven auto-updates.** Parsing Gmail for "thanks for applying" / "let's schedule a call" signals to advance pipeline state is Phase 3b. v1 is fully manual.
- **Airtable / Google Sheets mirrors.** Could be v1.5 if Notion proves out. Not in Phase 3a scope.
- **Multiple pipelines per job.** One linear pipeline per job. Users who have two pipelines for the same company (e.g., two roles) create separate jobs. The tracker does not model branches, merges, or role transfers.
- **Bi-directional Notion sync.** The mirror is one-way (JobHunt → Notion). Changes made inside Notion are not pulled back.

## Pipeline states

These are the **tracker dimension** — the lifecycle of a submitted application at the company's end. They are distinct from `jobs.status` (the apply-flow dimension: `queued | extracted | tailored | rendered | ready_to_submit | submitted | failed | blocked`).

| State | Short definition |
|---|---|
| `applied` | Default. Application submitted; nothing heard back yet. Set automatically the first time `applications.outcome.status === 'success'`. |
| `response` | Company has acknowledged the application with more than an auto-reply. Could be a recruiter email, a "we're reviewing" note from a human, or an explicit follow-up request. |
| `phone_screen` | A recruiter or hiring manager screen is scheduled or completed. Includes 30-min intros and take-home assignments sent alongside. |
| `interview_onsite` | A technical interview, hiring-manager panel, or onsite (in-person or virtual) is scheduled or completed. Anything beyond the first screen. |
| `offer` | Written or verbal offer extended. Terminal success state for the pipeline. |
| `rejected` | Explicit rejection received at any stage. Terminal. |
| `ghosted` | No response for long enough that the user has written it off. Terminal. No automatic "N weeks passed" rule in v1 — the user sets it. |

**Shape on disk:** a single TEXT column `jobs.pipeline_state` — canonical values only, validated by the repository layer.

## State transitions

The tracker is a recording tool, not a workflow engine. It enforces one rule only: **the current state must be one of the canonical seven.** All other constraints are advisory.

**Common forward path:**

```
applied → response → phone_screen → interview_onsite → offer
                                                     → rejected
                                                     → ghosted
```

**Manual override escape hatch.** From any state, the user can set any other state via the UI. Reasoning: real hiring flows skip steps (some roles go straight from applied to onsite; offers get rescinded; ghosted candidates sometimes re-engage weeks later). The helper emits a soft warning in the UI when a transition is unusual (e.g., `offer → phone_screen` or `rejected → offer`) but never blocks it.

**Transitions JobHunt sets automatically in v1:**

- On first `applications.outcome.status === 'success'`, set `jobs.pipeline_state = 'applied'` if not already set.
- Nothing else. All other changes are user-initiated.

**What Phase 3b will add (not here):** Gmail-driven auto-transitions like `applied → response` when a human reply is detected, and calendar-driven `response → phone_screen` when a meeting appears.

## Schema (v6 migration)

Current version is 4 (from `apps/main/src/db/migrate.ts`). Phase 1c's ATS work reserves v5. Phase 3a takes **v6**:

```sql
ALTER TABLE jobs ADD COLUMN pipeline_state TEXT NOT NULL DEFAULT 'applied';
ALTER TABLE jobs ADD COLUMN pipeline_notes TEXT NOT NULL DEFAULT '';
ALTER TABLE jobs ADD COLUMN pipeline_updated_at INTEGER;
```

All three are additive, follow the idempotent `try/catch "duplicate column name"` pattern from migrations 2 and 3. `pipeline_updated_at` is nullable so jobs that never had pipeline data (legacy rows, or unsubmitted jobs) stay null.

**Pipeline history as `job_events`.** A separate append-only table recording every pipeline transition with timestamp, from-state, to-state, note, and source (`user` | `auto` | `notion_sync`) is a clear v1.5 upgrade — it enables audit trails, metrics ("median days from applied to phone_screen"), and rollbacks. **Recommended v1.5, not v1.** v1 keeps only the current state + `pipeline_updated_at` on the jobs row. This is good enough for the UI shipping here; we defer the cost of designing a clean event schema until we have real data to shape it against.

## UI

**Job Detail page — new "Pipeline" section** below the Review & Submit panel (or, for already-submitted applications, below the outcome banner):

- Header: "Pipeline" + small text "Tracker for the hiring side — separate from apply status."
- Dropdown: current state (7 options). Changing it does not auto-save; it stages a change.
- Textarea: `pipeline_notes` (multi-line, up to ~2000 chars). Free-form — "spoke with Jane in recruiting Tuesday, next step panel on May 3."
- Button: **Update pipeline**. On click, persists both fields, bumps `pipeline_updated_at`, and (if Notion mirror enabled) enqueues a sync job.
- Soft-warning banner: shown if the new state is an unusual transition (e.g., from a terminal back to an earlier stage). "Unusual transition — confirming this just logs the change, nothing is lost."

**Job cards (Dashboard, Applications tab) — second pill.** Cards currently show one pill for `jobs.status`. Add a second pill beside it, using its own palette:

| Pipeline state | Pill color |
|---|---|
| `applied` | stage-blue (muted blue) |
| `response` | stage-blue (brighter) |
| `phone_screen` | stage-blue (brighter still) or amber-light |
| `interview_onsite` | gold |
| `offer` | green |
| `rejected` | muted-red / gray |
| `ghosted` | neutral gray |

Palette choices are deliberate: early-stage blues progress in saturation, interviews move into warm gold for "active and valuable," offer is unambiguously green, and terminal non-wins are desaturated so a list of rejections doesn't visually dominate live opportunities.

Only show the pipeline pill when the application has been submitted (`applications.outcome.status === 'success'`). Queued / failed / blocked jobs don't show it — the pipeline hasn't started.

## Applications-tab grouping

On the Applications tab, add a segmented control: **Group by**: `Chronological` (default) | `Pipeline state`.

Chronological: unchanged from today — list sorted by `applied_at` descending.

Pipeline state: sectioned list with headers for each state in order (`offer`, `interview_onsite`, `phone_screen`, `response`, `applied`, then terminal states `rejected`, `ghosted`). Count in each header: "Phone screen (3)". Within each section, sort by `pipeline_updated_at` descending. Collapsed by default for terminal states (`rejected`, `ghosted`) to keep the scroll short.

The grouping choice persists across sessions via a user preference key (`ui.applications_group_by`).

## Metrics (optional v1.5)

Dashboard could surface a simple counter row above the job list:

> 24 applied · 3 phone screens · 1 onsite · 0 offers — 12% response rate

Where "response rate" = `(applications with pipeline_state beyond 'applied') / (total applications where pipeline_state is not null)`. Rejected and ghosted count as responses; only `applied` means no response yet.

**v1.5, not v1.** The pipeline UI has to exist first. Once users have been filling in pipeline states for a few weeks, metrics become meaningful; shipping them on day one would show "0/0" for every user and undersell the feature.

## Notion mirror (optional, v1.5)

A new Settings tab: **Integrations** → **Connect Notion**.

**First-time setup flow:**

1. User clicks **Connect Notion**. Modal opens.
2. Modal has two inputs: **Integration token** (`secret_xxx...`) and **Parent page URL or database ID**.
3. Inline instructions link out to Notion's "Create an integration" doc: "In Notion, create an internal integration at notion.so/my-integrations, copy the Internal Integration Token, then share the target page with the integration from the page's `•••` menu."
4. On submit, JobHunt:
   - Validates the token by calling `GET /v1/users/me` against the Notion API.
   - If the parent input is a **page URL**, creates a new child database on that page with the columns below. If it's an existing **database ID**, validates that the database has the expected schema or offers to add missing columns.
   - Stores the token in Electron `safeStorage` (reusing the vault infrastructure from Phase 2's account handling — see `apps/main/src/credentials/vault.ts`).
   - Stores the database ID in SQLite (`settings` table, key `notion_database_id`) alongside a `notion_enabled = 1` flag.
5. Triggers an initial full sync — one Notion page per submitted application.

**Columns on the Notion database:**

| Notion column | Type | Source |
|---|---|---|
| Title | title | `jobs.title` |
| Company | rich_text | `jobs.company` |
| URL | url | `jobs.url` |
| Pipeline State | select (7 options: applied, response, phone_screen, interview_onsite, offer, rejected, ghosted) | `jobs.pipeline_state` |
| Applied At | date | `applications.applied_at` (Unix ms → ISO) |
| Notes | rich_text | `jobs.pipeline_notes` |
| PDF Link | url | optional; points to the local PDF path (not remotely accessible — purely a reference). Can be left empty in v1.5 if too awkward. |

**What the mirror does NOT send:** full resumes, tailored-resume markdown, filled form contents, credentials, ATS scores, screenshots. Only the seven columns above.

**Disconnecting:** Settings → Disconnect Notion removes the token from `safeStorage` and clears `notion_database_id`. Does not delete existing Notion pages — those remain for the user to clean up or keep as an archive.

## Sync logic

**Trigger:** every write to `jobs.pipeline_state` or `jobs.pipeline_notes` enqueues a sync job for that `job_id`. Implementation: a `notion_sync_queue` table with columns `(id, job_id, action, attempts, next_attempt_at, last_error)`. `action` is `upsert` (v1.5 doesn't need `delete`).

**Worker:** a background interval in the server process (`apps/server/src/integrations/notion/worker.ts`) polls the queue every 5s. For each due row:

1. Look up the corresponding Notion page ID (cached in a `notion_page_map` table: `job_id → notion_page_id`).
2. If a Notion page ID exists → call `PATCH /v1/pages/:page_id` with updated properties.
3. If not → call `POST /v1/pages` with `parent.database_id` and store the returned page ID.
4. On success, delete the queue row.
5. On failure:
   - If the response is `404` (page was deleted in Notion), drop the cached page ID and re-enqueue as a fresh create. This is the "re-run sync will recreate" path noted in Risks.
   - If the response is `401` / `403`, mark the queue row failed and emit a UI warning: "Notion token rejected — reconnect in Settings."
   - Other errors: increment `attempts`. Exponential backoff: `next_attempt_at = now + 2^attempts seconds`. Max 5 retries, then the row is marked failed and surfaced in Settings.

**Rate limiting.** Notion's public API limit is roughly 3 requests per second. The worker runs at most one request per 350ms (safe margin). If the queue has a backlog, it drains at that rate — a user updating 20 applications back-to-back sees them land in Notion over ~7 seconds, which is fine.

**Settings visibility.** The Integrations tab shows: connection status, last successful sync timestamp, queue depth, and a list of failed rows with their error messages and a "Retry" button per row.

## Credentials

Notion integration tokens are stored in Electron `safeStorage`, encrypted with the OS keychain. This reuses the vault infrastructure introduced for site credentials (Phase 2 account handling):

- Token blob lives in `userData/credentials.enc` alongside site credentials (different key in the encrypted JSON blob).
- A `notion_integration` row in the same `site_credentials`-adjacent surface — or, cleaner, a separate `notion_connection(id, created_at)` table that only records the *existence* of a connection. The token itself is never in SQLite.
- If `safeStorage.isEncryptionAvailable()` is false, the Integrations UI shows a clear "Encryption unavailable — can't store Notion token" message and disables the Connect button. Same fallback as Phase 2.

## Privacy

The Notion mirror is **opt-in and explicit**. Before the first sync, the Connect Notion modal shows a plain-language disclosure:

> Connecting Notion sends your job titles, company names, job URLs, pipeline states, and your pipeline notes to Notion's servers using the integration token you provide. JobHunt does not send: your resume, tailored resumes, filled application forms, login credentials, ATS scores, or screenshots. The mirror is one-way — changes you make in Notion are not pulled back into JobHunt. You can disconnect anytime from Settings; disconnecting removes the token but does not delete existing Notion pages.

Disclosure copy is committed into the code (not just docs) so a future refactor can't silently change what's sent.

## Testing

**Unit tests:**

- `pipelineTransitions.test.ts` — the state-transition helper: every canonical → canonical pair is allowed, invalid state strings are rejected, the "unusual transition" flag fires for the documented edges (e.g., `offer → phone_screen`).
- `notionPayload.test.ts` — the mirror-payload builder: given a `(job, application)` fixture, produces a stable JSON shape matching Notion's properties schema. Tests that disallowed fields (resume, screenshots) are never included.
- `migrate.test.ts` — adds v6 migration coverage: fresh DB, upgrade-from-v5, idempotent re-run, and verifies default values on existing rows.

**Integration tests:**

- `notionSync.test.ts` with a mocked Notion client (hand-rolled HTTP mock, not a real SDK). Covers: first-time create, subsequent update, 404 → recreate, 401 → surface error, exponential backoff on 5xx, max-retry exhaustion.
- `applicationsGrouping.test.ts` — API response grouped by pipeline state sorts correctly and respects the user preference.

**Manual test plan:** a short checklist in the PR description covering: create a Notion integration, paste token, verify database is created with correct columns, update pipeline state on two jobs, confirm Notion shows the updates, delete a Notion page manually, update pipeline again, confirm the page is recreated.

## Risks

1. **Notion API rate limiting (3 req/sec).** Worker throttles to 1 req / 350ms. Batch operations are not used in v1.5 because the Notion batch API only supports reads. If a user imports 100+ applications at once in the future, we add a progress bar and accept the ~35-second drain.
2. **Users accidentally deleting Notion pages.** Accepted risk. The next sync for that job recreates the page. The user may see duplicate pages if they deleted the original but didn't tell JobHunt — tolerable for v1.5.
3. **Data drift between JobHunt and Notion.** If a user edits a field in Notion (e.g., changes pipeline state), the change is *not* pulled back. On the next JobHunt-side update for that job, the Notion value is overwritten. This is documented in the privacy disclosure and in the Integrations tab. Users who want Notion-driven edits need Phase 3c or later.
4. **Notion workspace or integration token rotated externally.** Sync starts 401ing; the worker stops retrying after 5 attempts on that row, surfaces the error in Settings, and prompts the user to reconnect. Tested.
5. **Pipeline state as a simple enum.** Some users will want custom states ("final round", "reference check"). v1 says no — custom states explode the UI, the Notion select column, and metrics. If there's strong demand, v2 can add a user-defined list. For now, the seven canonical states cover 95% of hiring pipelines.
6. **`job_events` history deferred.** Without the event log, undoing an accidental state change requires the user to remember what it was before. Notes field partially compensates. If this proves painful in practice, we promote `job_events` into v1 of a future minor.

## Scope for v1 (ships in this phase)

- v6 migration: `pipeline_state`, `pipeline_notes`, `pipeline_updated_at` on `jobs`.
- Pipeline section on Job Detail (dropdown + notes + update button).
- Second pill on job cards with the documented color palette.
- Applications-tab Group by: Chronological / Pipeline state.
- Unit tests for the transition helper.

## Scope for v1.5 (tracked separately)

- Notion mirror end-to-end (Settings Integrations tab, connect flow, worker, queue table, credential storage, privacy disclosure, rate limiting, retry logic).
- Dashboard metrics counter row.
- `job_events` append-only history table + migration + event emitters on pipeline changes.

Splitting v1 / v1.5 keeps the first PR reviewable and gives us a working local-only tracker before we take on an external-service dependency.

## Open questions

- Whether to gate the Notion mirror behind a "beta" flag in Settings for the first release, or ship it alongside v1.5. Leaning toward beta flag for safety.
- Whether `pipeline_notes` should be markdown (rendered on Notion with rich_text blocks) or plain text. v1.5 default is plain text; markdown support is a follow-up if users ask.
