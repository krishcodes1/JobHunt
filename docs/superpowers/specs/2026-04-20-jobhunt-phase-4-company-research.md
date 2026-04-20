# JobHunt Phase 4 — Company Research Panel

- **Date:** 2026-04-20
- **Status:** Draft (awaiting user approval)
- **Follows:** [Phase 1b auto-apply](2026-04-19-jobhunt-phase-1b-auto-apply.md), [Phase 1c server refactor](2026-04-19-jobhunt-phase-1c-server-refactor-upload-ats.md)

---

## Overview

When the user opens a Job Detail page, give them a quick, honest read on the company before they decide whether to apply. A new "About this company" card sits above the tailored resume and surfaces four opportunistic signals — salary range (Levels.fyi), tech stack (the company's public GitHub org), recent news (Hacker News threads), and a one-line summary (homepage meta description). Everything is best-effort: if a signal can't be fetched, the card shows a short "no data" reason and the rest of Job Detail renders normally. The panel is informational — it never blocks Apply or Submit.

## Goals

1. Give the user a 10-second gut check on a company without leaving JobHunt — salary sanity, tech stack, recent news.
2. Never block or slow the core flows. Research loads async, in parallel with (not in front of) tailor / PDF / review.
3. Be aggressive about caching so we hit public endpoints at sane frequency — each signal refetched only after its TTL, per company.

## Non-goals (v1)

- Paid data sources — LinkedIn Sales Navigator, Crunchbase premium, ZoomInfo. All require paid accounts we won't pay for.
- Glassdoor review scraping. TOS risk, fragile DOM, and the signal is noisy. We skip it entirely in v1.
- Competitive analysis ("who else is in this space?"). Out of scope.
- Funding history / cap-table data. Possible Phase 5 if ever.
- Employee sentiment / review aggregation. Too noisy, too risky.

## Signals surfaced (v1 scope)

| Signal | Source | TTL |
|---|---|---|
| Salary range for similar roles at this company | Levels.fyi `/companies/<slug>/salaries.md` (LLM-friendly markdown per their own docs) | 24h |
| Tech stack snapshot (top languages + notable frameworks) | GitHub public org: `/orgs/<slug>/repos` + top-3 repo manifests | 7d |
| Recent news | HN Algolia `search?query=<company>&tags=story&numericFilters=created_at_i>NOW-90d` | 6h |
| Company one-liner (summary) | Homepage `<title>` + `meta[name=description]` | 7d |
| Company size (deferred from v1) | LinkedIn public page if scrapable, else skip | — |

v1 ships Levels salary + GitHub tech stack + HN news. One-liner and size are deferred — structurally the adapters fit the same interface, we just don't enable them in the first cut.

## User flow

1. User opens Job Detail. The tailored resume, apply screenshot, filled-fields table, review panel, and submission verdict render as they do today.
2. **NEW:** Above the tailored resume, an "About this company" card appears immediately with four subcards (Salary, Tech, News, Summary). Each subcard starts in a loading state.
3. The server fires off the composite `companyResearch(company)` call (async, non-blocking). Each adapter runs in parallel with its own 5s timeout.
4. As results come in (or fail), subcards update individually:
   - **Result:** icon + one-line headline + 1–2 line detail. Click to expand into a modal with more context + a link to the source.
   - **Not available:** one-line reason (e.g., "No salary data found on Levels.fyi for similar roles at this company", "No public GitHub org found for Stripe"). Never alarming, never noisy.
5. If the user closes the page before research completes, the in-flight fetches are cancelled; whatever landed is cached regardless.
6. On second visit to any Job Detail for the same company, cached rows serve instantly and the card renders in one frame.

## Architecture

New module `apps/server/src/research/` (lives on the server side, same as ATS / tailor — all outbound fetch + cache stays server-side). One adapter per source, uniform interface:

```ts
// apps/server/src/research/types.ts
export type Signal =
  | { kind: 'salary';  median?: number; range?: [number, number]; currency: string; sourceUrl: string }
  | { kind: 'tech';    languages: string[]; frameworks: string[]; sourceUrl: string }
  | { kind: 'news';    items: Array<{ title: string; url: string; points: number; date: string }> }
  | { kind: 'summary'; tagline: string; sourceUrl: string };

export interface ResearchAdapter<T extends Signal> {
  kind: T['kind'];
  ttlSeconds: number;
  fetch(company: string): Promise<T | null>;
}
```

Adapters:

```
apps/server/src/research/
├── types.ts
├── slug.ts              # company → slug resolver (see below)
├── cache.ts             # read/write company_research_cache, TTL aware
├── composite.ts         # companyResearch(company): runs all adapters in parallel
├── adapters/
│   ├── levels.ts        # fetch https://www.levels.fyi/companies/<slug>/salaries.md
│   ├── github-org.ts    # fetch https://api.github.com/orgs/<slug>/repos + manifests
│   ├── hn-news.ts       # fetch https://hn.algolia.com/api/v1/search
│   └── company-site.ts  # fetch https://<domain> and parse meta tags (deferred)
└── composite.test.ts
```

`companyResearch(company)` does:

1. Resolve slug (see below).
2. For each enabled adapter: check cache → if fresh, return it; else call `adapter.fetch(slug)` with 5s timeout; write result (or error) to cache; return it.
3. Aggregate `{salary, tech, news, summary}` and return.

All fetching uses Node `fetch` (Levels markdown, GitHub API, HN Algolia, homepage HTML). No new deps. If a site ever gates behind JS we fall through to the bundled Playwright, but v1 targets plain-HTTP endpoints.

## Caching

New table `company_research_cache`:

```sql
CREATE TABLE company_research_cache (
  company_slug TEXT NOT NULL,
  signal_type  TEXT NOT NULL,       -- 'salary' | 'tech' | 'news' | 'summary'
  data_json    TEXT,                -- the cached Signal JSON; NULL if error
  error        TEXT,                -- error message if fetch failed; NULL on success
  fetched_at   INTEGER NOT NULL,    -- unix seconds
  PRIMARY KEY (company_slug, signal_type)
);
```

Per-signal TTLs (see table above). Cache is consulted on every Job Detail open; a row is considered fresh if `now - fetched_at < ttl`. Error rows are cached too — if GitHub returns 404 for an org, we remember that for the TTL instead of re-fetching on every page load. After TTL, we retry.

A tiny helper `invalidate(company_slug, signal_type?)` lets the UI offer a "Refresh" link on a subcard if the user wants to force a retry sooner.

## Schema (v8 migration)

One new table, no changes to `jobs` / `applications`:

```sql
-- apps/server/src/db/migrations/008-company-research-cache.sql
CREATE TABLE company_research_cache (
  company_slug TEXT NOT NULL,
  signal_type  TEXT NOT NULL,
  data_json    TEXT,
  error        TEXT,
  fetched_at   INTEGER NOT NULL,
  PRIMARY KEY (company_slug, signal_type)
);
```

Existing migration runner handles the bump.

## Company slug resolution

Input is `job.company` — free text, usually from the JD extractor. Examples: `"Stripe"`, `"Stripe, Inc."`, `"Anthropic PBC"`, `"OpenAI"`.

Normalization:

1. Lowercase.
2. Strip trailing corporate suffixes: `, inc`, `inc.`, `llc`, `ltd`, `corp`, `pbc`, `co.`, `gmbh`.
3. Collapse whitespace, replace spaces with `-`.
4. Strip punctuation.

Result: `"Stripe, Inc."` → `stripe`, `"Anthropic PBC"` → `anthropic`, `"Hugging Face"` → `hugging-face`.

**First-time confirmation.** The first time we resolve a given raw company string to a slug, the UI shows a subtle inline confirm on the card: "Looking up **Stripe** on Levels.fyi / GitHub / HN — right company?" with Yes / Not quite. "Not quite" opens a tiny input where the user can override the slug. The mapping is stored (`company_slug_overrides(raw_company, slug)` — part of the same migration file) so future jobs with the same raw `company` skip the confirm.

## Tech stack inference

`adapters/github-org.ts`:

1. `GET https://api.github.com/orgs/<slug>/repos?per_page=100&type=public&sort=updated`.
2. Filter out forks (`fork: false`) and archived repos. Take top 10 by stars.
3. Aggregate language counts (GitHub returns a primary `language` per repo). Output sorted unique list, top 5.
4. For the top 3 repos by stars, fetch manifests:
   - `GET /repos/{owner}/{repo}/contents/package.json` → parse `dependencies` + `devDependencies` keys.
   - `GET /repos/{owner}/{repo}/contents/requirements.txt` → parse package names.
   - `GET /repos/{owner}/{repo}/contents/go.mod` → parse `require` block names.
   - 404s are silent.
5. Filter manifest names against a small curated allowlist of "notable frameworks" (React, Next.js, Django, FastAPI, Rails, Spring, Flask, Vue, Svelte, TensorFlow, PyTorch, etc.) to avoid surfacing noise like `lodash`. Output top 5 matched frameworks.
6. Return `{ languages, frameworks, sourceUrl: https://github.com/<slug> }`.

Unauthenticated GitHub is rate-limited to 60 requests / hour per IP. With a 7-day cache per company, this is plenty for personal use. If the user ever blows the limit, the adapter caches the 403 as an error row and retries after TTL.

## News relevance

`adapters/hn-news.ts`:

1. `GET https://hn.algolia.com/api/v1/search?query=<company>&tags=story&numericFilters=created_at_i>NOW-90d&hitsPerPage=20`.
2. Filter out hits where the company name appears **only** in the comment body — require a match in `title` or `story_text`. (Algolia highlights matched fields; we filter on `_highlightResult.title` or `_highlightResult.story_text` being non-empty.)
3. Deduplicate by `story_id`.
4. Sort by HN `points` descending; take top 3.
5. Return `{ items: [{title, url: https://news.ycombinator.com/item?id=<id>, points, date}] }`.

Sparse coverage for non-tech companies is expected and shows as "No recent Hacker News threads about <company> in the last 90 days." Normal, not an error.

## UI — "About this company"

New card component, sits immediately above the tailored resume on Job Detail. Layout: four subcards in a 2×2 grid (stacks vertically on narrow widths).

| Subcard  | Headline                         | Detail line                         |
|----------|----------------------------------|--------------------------------------|
| Salary   | `$180k–$260k median`             | `Similar roles at Stripe · Levels.fyi` |
| Tech     | `TypeScript, Ruby, Go`           | `React, Rails seen in top repos`    |
| News     | `3 threads in last 90 days`      | `Most recent: "Stripe ships ..." (125 pts)` |
| Summary  | `Financial infrastructure for the internet` | `stripe.com`         |

Each subcard:

- Has an icon (dollar / code-brackets / newspaper / quote).
- Loading state: subtle shimmer with the label.
- Error / empty state: muted text, one-line reason, no red.
- Click opens a modal with the full detail (salary breakdown table, full language + framework lists, all 3 news items with linked titles + points, homepage link).
- Modal always shows source attribution + link out ("View on Levels.fyi", "Open on GitHub", "Thread on Hacker News").

The card has a "Refresh" affordance (small icon in the corner) that calls `invalidate(company_slug)` and reloads the whole card.

## Empty / unavailable states

Per subcard, when a signal is missing:

| Signal | Message |
|---|---|
| Salary | "No salary data on Levels.fyi for similar roles at <Company>." |
| Tech   | "No public GitHub organization found for <Company>." |
| News   | "No Hacker News threads mentioning <Company> in the last 90 days." |
| Summary| "Couldn't read <Company>'s homepage." |

Never shout. Never block. The card just deflates the one subcard and leaves the rest alone.

## Attribution

- Levels.fyi: salary subcard and modal must link to `https://www.levels.fyi/companies/<slug>/salaries`. Per their data policy on the `.md` endpoints.
- Hacker News: every news item links to `https://news.ycombinator.com/item?id=<id>`.
- GitHub: tech subcard and modal link to `https://github.com/<slug>`.
- Homepage: one-liner subcard links to the company's homepage.

Attribution text is visible in the modal, not hidden in a tooltip.

## Error handling

- Per-source failures are fully isolated. A 500 from Levels doesn't affect the GitHub or HN subcards.
- Every error writes an error row to `company_research_cache` (with `error`, `data_json = NULL`). The UI renders the same "no data" state as a genuine empty result — users don't need the distinction.
- Errors are retried after the signal's TTL. No exponential backoff; the TTL is the retry interval.
- Timeouts (5s per adapter) are treated as errors.
- All adapter errors are logged with `log.warn({ adapter, company_slug, err })` but never bubble to the user as a toast. The card is nice-to-have.

## Testing

- Unit per adapter, driven off recorded fixtures in `apps/server/src/research/__fixtures__/`:
  - `levels-openai.md`, `levels-missing.md`
  - `github-openai-repos.json`, `github-openai-package.json`, `github-404.json`
  - `hn-openai.json`, `hn-empty.json`
  - `homepage-openai.html`, `homepage-bad.html`
- `slug.ts` unit tests covering the normalization table above.
- `cache.ts` unit tests for TTL boundaries and error-row round-trips.
- Integration test: `composite.test.ts` runs `companyResearch("openai")` with all adapters pointing at the fixture server and asserts the aggregated output shape + caching behavior on second call.
- No live-network tests in CI.

## Risks

1. **Levels.fyi rate-limits or blocks scrapes.** Mitigation: 24h cache per company + single request per signal. If they start blocking, we drop salary gracefully (it becomes a "no data" subcard). We don't retry aggressively.
2. **A company's public GitHub org ≠ its real production stack.** OpenAI's public repos are CLIs and SDKs, not the training stack. We label the Tech subcard honestly as "Public GitHub activity" (not "Tech stack"), and the modal clarifies it's based on open-source repos.
3. **HN has thin coverage for non-tech companies.** Expected. We show the empty state without apologizing for it.
4. **Slug mis-resolution.** `"Apple"` → `apple` on Levels is right; `apple` on GitHub is wrong (it's `apple` the org, but not the iPhone company's main org — they use `apple-oss-distributions`, etc.). The one-time confirm + override dictionary handles this. After one correction per company, future jobs are accurate.
5. **Homepage meta fetch gets 403 / JS-only pages.** Non-blocking. Summary subcard just empties out. (This is one of the reasons we defer it from v1.)

## Scope for v1

Ship:

- Levels.fyi salary adapter
- GitHub org tech-stack adapter
- HN news adapter
- Caching + slug resolution + confirm UI
- "About this company" card with four subcards (Summary subcard renders an empty state — adapter lands, just not enabled)
- Schema v8 migration

Defer:

- Summary (homepage meta) and Size (LinkedIn) adapters to v1.5.
- User-entered notes per company. Could come in v1.5 as a `jobs.research_notes TEXT` column on the existing `jobs` table — no schema rewrite needed.

## Constraints

- Respect public endpoints. One request per signal per company per TTL. No polling, no retries within the TTL.
- Attribution + source links are required on every surfaced signal.
- All outbound calls go through Node `fetch` or the already-bundled Playwright. No new deps.
- Research is nice-to-have. The app continues to work fully if the card fails to render at all. Apply and Submit never wait on research.

## Open questions

1. Do we want to optionally let the user manually paste a GitHub org handle in the confirm step (for companies whose legal name doesn't match the GH slug)? Planned yes — it drops into the same override dictionary.
2. Should salary be filtered by `job.title` at query time, or shown as a "similar roles" mean? v1: show the Levels markdown's default "similar roles" aggregate. Per-title filtering is a v1.5 nice-to-have.
