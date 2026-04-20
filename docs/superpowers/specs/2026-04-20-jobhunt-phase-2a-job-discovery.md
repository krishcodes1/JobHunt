# JobHunt Phase 2a — Job Discovery via Public ATS APIs

- **Date:** 2026-04-20
- **Status:** Draft (awaiting user approval)
- **Builds on:** [Phase 1a walking skeleton](2026-04-17-jobhunt-desktop-app-design.md), [Phase 1b auto-apply](2026-04-19-jobhunt-phase-1b-auto-apply.md)

---

## Overview

Users define saved searches (role keywords + location + a target-company list) and JobHunt polls the public Greenhouse, Lever, and Ashby job-board endpoints for matching open roles. Matches are deduped by per-ATS external ID, materialized as `jobs` rows with `source='search'`, and surface in the existing Applications tab as normal cards the user can Apply on with one click. The entire Phase 1b apply pipeline (tailor -> render -> fill -> review -> submit) stays untouched — Phase 2a only adds a new way to *ingest* jobs.

## Goals (v1)

1. Let the user create and manage saved searches from a new **Searches** tab (name, role keywords, location filter, target-company list).
2. Fetch open roles from each target company's public ATS endpoint (Greenhouse + Lever in v1, Ashby deferred to v1.5), normalize into a common shape, and keyword-match them against the user's search.
3. Auto-create a `jobs` row for every new match, deduped so the same posting from the same company never creates two rows across runs or across searches.
4. Show a "new since last run" pill on match cards in the Applications tab, and a match count + last-run timestamp on the Searches tab.
5. Provide a manual **"Run now"** button per search for v1; run entirely offline-capable and cost-free (only HTTP GETs to public endpoints; no Claude calls in the v1 matching path).

## Non-goals (v1)

- **LinkedIn Jobs scraping.** TOS risk plus aggressive anti-bot. Deferred indefinitely; may never ship.
- **Workday discovery.** No public job-board API; each tenant is different. Deferred.
- **Indeed / ZipRecruiter / Handshake.** Either no public API or aggregator TOS risk. Deferred.
- **Scheduled polling.** v1 is manual "Run now" only. A scheduled-poll worker is Phase 2a v1.5.
- **Semantic matching via Claude.** v1 is keyword-only. Claude-assisted matching is Phase 2a.1.
- **Auto-apply on matches.** Matches surface as normal jobs; the user still clicks Apply. Discovery never submits anything automatically.
- **Company-name auto-discovery / suggestion.** v1 users bring their own list of target companies (by ATS slug). A company-lookup helper is a later polish item.

## User flow

### Creating a search

1. User opens the new **Searches** tab and clicks **New search**.
2. Form fields:
   - **Name** ("NYC SWE internships", free text).
   - **Role keywords** — two comma-separated inputs: *include* (all must match any title) and *exclude* (any match disqualifies).
   - **Location filter** — free-text regex. Empty = any location. Examples: `New York|NYC|Remote`, `.*` for anywhere.
   - **Remote OK** checkbox — if checked, any posting whose normalized location contains "remote" passes the location filter regardless of the regex.
   - **Target companies** — a multi-add list of `{ ats: 'greenhouse' | 'lever', slug: string }` pairs. The slug is what appears in the company's ATS URL (e.g., Stripe's Greenhouse slug is `stripe`). v1 cap: 20 companies per search.
   - **Date posted** (optional) — "last 7 days" / "last 30 days" / "any".
3. Save -> a row is written to the new `searches` table.

### Running a search

1. User clicks **Run now** on a saved search.
2. JobHunt spawns one concurrent fetch per company (capped at 4 in flight globally). Each adapter hits the company's public ATS endpoint and returns a normalized `AtsJob[]`.
3. Postings are filtered against the search's include/exclude/location/date rules.
4. For each surviving posting, JobHunt checks `search_matches` by `(ats, company_slug, external_id)`. If unseen, insert a new `jobs` row (`source='search'`, `status='queued'`) and a `search_matches` row linking it to this search. If already seen by any search, insert only a new `search_matches` row pointing at the existing `jobs.id`.
5. The search's `last_run_at` is updated. The Searches tab shows a count of new-since-last-run matches.
6. User switches to the Applications tab. New matches appear as normal cards with a small **new** pill. One click on Apply runs the existing Phase 1b flow unchanged.

### Editing / deleting

- Editing a search changes filters; existing `search_matches` rows are kept (history is stable). The next run re-evaluates all company postings against the new filters.
- Deleting a search removes `search_matches` rows pointing at it. `jobs` rows are NOT deleted — they remain in the Applications history, which reflects what the user has already worked on.

## Architecture

```
apps/main/src/
|-- discovery/                  # NEW module
|   |-- adapters/
|   |   |-- types.ts            # AtsAdapter interface + AtsJob shape
|   |   |-- greenhouse.ts       # concrete adapter
|   |   |-- lever.ts            # concrete adapter
|   |   |-- ashby.ts            # v1.5; stubbed in v1
|   |-- matcher.ts              # filter AtsJob[] against a Search's rules
|   |-- scheduler.ts            # run-search orchestrator (concurrency, 429 backoff)
|   |-- dedupe.ts               # external_id -> jobs.id lookup / upsert
|   `-- http.ts                 # shared fetch wrapper: UA header, timeout, 429 handling
|
|-- db/repositories/
|   |-- searches.ts             # NEW
|   `-- search-matches.ts       # NEW
|
|-- flows/
|   `-- run-search.ts           # NEW — thin wrapper wiring adapters + matcher + dedupe + DB
|
`-- ipc.ts                      # extended with searches:* handlers

apps/renderer/src/
|-- pages/
|   `-- Searches.tsx             # NEW tab + create/edit/delete UI
`-- components/
    |-- SearchForm.tsx           # NEW
    `-- JobCard.tsx              # EXTEND — render a "new" pill when job.id is in this-run set
```

The existing apply flow (`flows/apply-to-job.ts`, `flows/submit-application.ts`, all `agent/tools/*`, the browser runner) is **untouched**. A job row created by discovery is indistinguishable from one created by paste or extension apart from its `source` value.

## Schema v5 migration

```sql
CREATE TABLE IF NOT EXISTS searches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  name TEXT NOT NULL,
  filters_json TEXT NOT NULL,          -- serialized SearchFilters (see below)
  created_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  last_run_at INTEGER
);

CREATE TABLE IF NOT EXISTS search_matches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  search_id INTEGER NOT NULL REFERENCES searches(id) ON DELETE CASCADE,
  ats TEXT NOT NULL,                   -- 'greenhouse' | 'lever' | 'ashby'
  company_slug TEXT NOT NULL,
  external_id TEXT NOT NULL,           -- per-ATS posting id
  job_id INTEGER NOT NULL REFERENCES jobs(id),
  matched_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  UNIQUE(search_id, ats, company_slug, external_id)
);

CREATE INDEX IF NOT EXISTS idx_search_matches_ext
  ON search_matches(ats, company_slug, external_id);
```

Added via a new entry in `apps/main/src/db/migrate.ts` under key `5`, using the same idempotent `CREATE TABLE IF NOT EXISTS` + per-statement try/catch pattern as v4. `CURRENT_VERSION` bumps from 4 to 5. `SCHEMA_SQL` is extended with both new tables so fresh DBs are correct.

`jobs.source` gains no new values — `'search'` is already part of the existing `'paste' | 'extension' | 'search'` set declared in Phase 1a.

## API adapters

A tiny interface:

```ts
export interface AtsJob {
  external_id: string;       // stable per posting per ATS
  title: string;
  location: string;          // normalized "City, State" or "Remote" — adapter's best effort
  url: string;               // public apply URL
  posted_at: number | null;  // unix seconds, or null if the ATS doesn't expose it
  jd_text?: string;          // optional — Greenhouse includes descriptions; Lever/Ashby may require a second call
}

export interface AtsAdapter {
  readonly name: 'greenhouse' | 'lever' | 'ashby';
  listJobs(companySlug: string): Promise<AtsJob[]>;
}
```

### Greenhouse

- Endpoint: `https://boards-api.greenhouse.io/v1/boards/<slug>/jobs?content=true` (public, unauthenticated).
- Docs: https://developers.greenhouse.io/job-board.html
- Shape: `{ jobs: [{ id, title, location: {name}, absolute_url, updated_at, content }] }`.
- `external_id = String(job.id)`. `jd_text = job.content` (stripped of HTML).

### Lever

- Endpoint: `https://api.lever.co/v0/postings/<slug>?mode=json` (public).
- Shape: `[{ id, text, categories: { location, team, commitment }, hostedUrl, createdAt, descriptionPlain }]`.
- `external_id = job.id` (Lever UUID). `jd_text = job.descriptionPlain`.

### Ashby (v1.5)

- Endpoint: `https://api.ashbyhq.com/posting-api/job-board/<slug>` (public JSON) or the public GraphQL at https://developers.ashbyhq.com/docs/public-job-posting-api.
- Deferred to v1.5 to keep the v1 slice small and because Ashby job boards are less common in the user's target set.

### Reference

Open-source fetcher for prior art: https://github.com/plibither8/jobber — worth skimming before implementing each adapter, not vendored.

### Adapter internals

- Shared `http.ts` wraps `fetch` with: `User-Agent: JobHunt/2a (+https://github.com/krishcodes1/jobhunt)` header, 10-second timeout, JSON parsing, and a retry-once-on-429-with-exponential-backoff policy (base 2s, max 30s, abort if still 429).
- Errors bubble up as typed failures; the scheduler swallows per-company failures (see Error handling).

## Search filter schema

Stored in `searches.filters_json`:

```ts
interface SearchFilters {
  include_keywords: string[];   // case-insensitive AND-any-match against title (and jd_text if available)
  exclude_keywords: string[];   // any match in title disqualifies the posting
  location_regex: string;       // '' = any
  remote_ok: boolean;           // if true, "remote" in location bypasses location_regex
  companies: Array<{ ats: 'greenhouse' | 'lever' | 'ashby'; slug: string }>;
  posted_within_days: number | null;  // null = any, else filter by posted_at
}
```

Matching rules, applied in order:

1. At least one `include_keyword` appears in `title` (case-insensitive, substring). If `include_keywords` is empty, pass.
2. No `exclude_keyword` appears in `title`.
3. If `remote_ok` and `location` contains "remote" (case-insensitive), pass location check. Else `location_regex` must match `location`. Empty regex passes.
4. If `posted_within_days` is set and `posted_at` is not null, require `now - posted_at <= posted_within_days * 86400`. If `posted_at` is null, pass (don't drop a posting just because the ATS hid the date).

`jd_text` is not used in v1 matching (cheaper, simpler, and avoids false positives from boilerplate). It's still captured on the `jobs` row for the apply flow.

## Scheduler

**v1: manual only.** One IPC: `searches:run({ search_id })` -> Promise<{ new_matches: number; total_fetched: number; failures: Array<{ company: string; reason: string }> }>.

Orchestrator:

1. Load the search + filters.
2. For each `{ ats, slug }` in `filters.companies`, enqueue a `listJobs` call.
3. Global concurrency cap of 4 in-flight requests (a simple semaphore inside `scheduler.ts`).
4. For each company that succeeds, run its postings through `matcher.ts`, then through `dedupe.ts`.
5. After all companies resolve (or fail), update `searches.last_run_at`, return the summary.

**v1.5: scheduled polling.** Add an interval timer in the main process that wakes every `runIntervalMinutes` (user-configurable per search; default 4 hours). Respects a per-company floor of "no more than one fetch per 30 minutes" so two overlapping searches targeting the same company share results. Background runs emit progress events the renderer shows as a small toast. Scope guard: scheduled polling is NOT part of the v1 implementation plan.

## Matching strategy

v1 is deliberately dumb: substring match on title plus regex on location. This is cheap, deterministic, testable, and — for the user's domain (SWE / tech roles with standard titles) — probably 90% as good as semantic matching.

**Phase 2a.1 (flagged, not in v1):** when the keyword matcher flags a posting as "borderline" (title matches an include keyword loosely, e.g., "Software Developer Intern" matched by include keyword "SWE"), optionally run a single cheap Claude call per posting asking "is this a genuine match for this search?" The answer is cached against `external_id` so re-runs don't re-query. Not implemented in v1; the user can adjust keywords instead.

## UI

### Searches tab

- New nav item **Searches** between Applications and Resume.
- Table with columns: Name, Companies (count), Last run, New matches, Actions (Run now / Edit / Delete).
- **New search** button opens `SearchForm.tsx`.
- `SearchForm.tsx` renders the filter inputs described above, plus a companies-list editor (add row -> pick ATS from dropdown, paste slug).
- After **Run now**, the row updates in place with the fresh timestamp and match count. A toast confirms "N new matches" or "No new matches."

### Applications tab

- Each `jobs` row created by discovery gets a small **new** pill in the card header when its `created_at` is within the last 24 hours OR it's in the current run's newly-inserted set. The pill is dismissed once the user opens the job detail.
- A filter control on the Applications tab: `Source: all | paste | extension | search`. Lets the user focus on discovery hits.

### Small touches

- Clicking a company slug chip in the Searches table opens that company's public job board in the default browser (Greenhouse and Lever both have discoverable public URLs derived from the slug).

## Deduplication

The natural key is `(ats, company_slug, external_id)`. Dedupe lives in `dedupe.ts`:

```
for each AtsJob from adapters:
  key = (adapter.name, company_slug, job.external_id)
  existing_job_id = lookup search_matches or jobs by that key
  if existing_job_id is null:
    insert jobs row (source='search', status='queued', url=job.url, title=job.title,
                     company=company_slug, jd_text=job.jd_text ?? null)
    job_id = last inserted id
  else:
    job_id = existing_job_id
  insert search_matches (search_id, ats, company_slug, external_id, job_id)
    on conflict do nothing  -- so re-running a search is idempotent
```

The `UNIQUE(search_id, ats, company_slug, external_id)` constraint on `search_matches` guarantees a given posting contributes at most one row per search. The `idx_search_matches_ext` index makes the cross-search "has anyone seen this posting before?" lookup fast.

## Rate limiting / etiquette

- **User-Agent header:** `JobHunt/2a (+https://github.com/krishcodes1/jobhunt)` on every request. Identifying ourselves is basic hygiene and helps any operator contact us before blocking.
- **Per-company cool-down:** the scheduler refuses to fetch the same `(ats, slug)` more than once per 10 minutes, tracked in an in-memory map (a manual "Run now" bypasses this only for the specific search's companies, but still enforces a 10-minute floor per company).
- **Global concurrency:** maximum 4 in-flight HTTP requests across all companies and searches. Implemented as a semaphore in `scheduler.ts`.
- **429 handling:** one retry with backoff (2s -> 4s -> 8s, capped at 30s). Second 429 -> abort this company with a `rate_limited` failure (partial results still persisted for other companies).
- **No request body, no auth, no cookies.** Pure `GET`. Nothing that looks like a scrape to the remote side.

## Error handling

- **Adapter failure:** per-company. A failure for `lever/foo` does not affect `greenhouse/bar`. Successes are persisted even when other companies fail.
- **Failure surface:** the `searches:run` result includes a `failures` array `[{ company, reason }]`. The Searches tab shows a small red dot next to any company row that failed last run, with hover-text for the reason.
- **Persistent failure:** if the same company fails 5 runs in a row, the UI suggests "this company may have removed its Greenhouse board — consider removing it from the search." No automatic removal.
- **Schema drift:** adapters validate required fields (`id`, `title`, `absolute_url` / `hostedUrl`). Missing required fields -> skip that posting with a warning logged to the main-process console. One posting's bad shape never kills a whole run.
- **Network offline:** `listJobs` fails fast; `searches:run` returns a result with 100% failures. The Searches tab shows a single banner "No network — try again."

## Testing strategy

- **Unit (adapters).** Each adapter tested against recorded JSON fixtures in `apps/main/tests/fixtures/ats/{greenhouse,lever}/*.json`. Fixtures cover: typical board, empty board, single-role board, multi-location posting, posting with missing optional fields. No live network in tests.
- **Unit (matcher).** Table-driven tests covering include-only, exclude-only, location regex, remote-ok, posted-within, and empty-filter cases.
- **Unit (dedupe).** In-memory SQLite; assert that running the same fixture twice yields the same `jobs.id` for identical `(ats, slug, external_id)` and that `search_matches` respects the unique constraint.
- **Integration.** `run-search.test.ts` wires the scheduler against local-fixture adapters (no HTTP), runs two searches with overlapping companies, asserts dedupe across searches and idempotency across runs.
- **Smoke (manual, pre-release).** One real fetch of a known Greenhouse board (`stripe`) and one Lever board. Assert non-zero results and valid shape. Not run in CI.
- **No live-network tests in CI.** ATS endpoints are third-party and flaky. Fixtures are captured from real boards and refreshed when adapters change.

## Risks

1. **ATSs may rate-limit or block abusive polling.** Low risk at our scale (<=20 companies, manual runs, 10-minute per-company floor). Mitigated further by the UA header, 4-concurrent cap, and 429 backoff. If a provider blocks us, the error surfaces per-company; the user can remove the offending slug.
2. **Endpoint deprecation.** Greenhouse and Lever have kept their public job-board APIs stable for years, but they're free to drop them. Mitigation: the adapter interface is small and each concrete adapter is ~100 lines; swapping to a new endpoint or HTML-scraping a specific board is a localized change.
3. **Match volume overwhelms the user.** Twenty big companies can produce hundreds of open roles, most irrelevant. Mitigations: the filter UI encourages tight `include_keywords` and `location_regex`; the default "new" pill only marks truly new-since-last-run matches; the user can delete a search and rebuild.
4. **Users pick wrong slugs.** "stripe" is easy; some companies are less obvious. Mitigation: after adding a company, the Searches UI shows the first two titles returned by the adapter as a sanity check. If the board returns 0 jobs and 0 errors, we flag the slug as "possibly wrong."
5. **Duplicate-company postings across ATSs.** A company could post the same role on both Greenhouse and Lever during a migration. v1 treats `(ats, slug, external_id)` as the unique key, so such a duplicate surfaces twice. Acceptable edge case; noted for v2 fuzzy dedupe.
6. **`jd_text` from Lever/Ashby may be lazy-loaded.** If an adapter doesn't return JD text in the list call, the apply flow's existing JD-extraction step (Playwright + Claude) covers it when the user clicks Apply. No special handling needed.

## Scope for v1

- **Adapters:** Greenhouse and Lever only. Ashby is scaffolded with a no-op `listJobs` and deferred to v1.5.
- **Scheduler:** manual "Run now" per search only. No background polling.
- **Matching:** keyword + location regex + remote + date filter. No Claude calls.
- **Limits:** max 20 companies per search. No limit on number of searches per user, but the Searches tab warns above 5 searches to keep the dashboard legible.
- **UI:** Searches tab + one new filter control on Applications. No dashboards, no charts.
- **Telemetry:** none. Local-only, no external analytics.

Slices, in order:

- **v1.0** — schema v5, Greenhouse adapter, matcher, dedupe, Searches tab with manual Run now.
- **v1.1** — Lever adapter.
- **v1.5** — Ashby adapter + scheduled polling with per-search interval.
- **v2a.1** — optional Claude semantic matching for borderline keyword hits.

## Privacy & cost

- All fetches are from the user's machine directly to public ATS endpoints. No intermediate server, no analytics, no logs shipped anywhere.
- No Claude usage in the v1 matching path -> zero Max credit spend from discovery. (The apply flow still uses Max when the user clicks Apply, unchanged from Phase 1b.)
- No new paid services. No API keys.
