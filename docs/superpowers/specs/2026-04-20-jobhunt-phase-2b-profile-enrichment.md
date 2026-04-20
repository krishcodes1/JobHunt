# JobHunt Phase 2b — Profile Enrichment (GitHub + LinkedIn + Portfolio Import)

- **Date:** 2026-04-20
- **Status:** Draft (awaiting user approval)
- **Builds on:** [Phase 1a walking skeleton](2026-04-17-jobhunt-desktop-app-design.md), [Phase 1c resume upload](2026-04-19-jobhunt-phase-1c-server-refactor-upload-ats.md), [Account handling](2026-04-20-jobhunt-account-handling.md)

---

## Overview

Let a user bootstrap their base resume and skills list from the sources they already maintain: their GitHub profile, their own public LinkedIn page, and their personal site. Today Phase 1c parses an uploaded PDF/DOCX into Markdown; Phase 2b adds three more inputs that produce the same kind of Markdown fragment, merge into the resume editor, and never save without an explicit click. GitHub is the anchor implementation (public REST API, deterministic, rate-limit-friendly). LinkedIn and portfolio scraping use headless Playwright + Claude to turn parsed HTML into clean Markdown, with strict fabrication guards on the merged output.

## Goals

1. One click on the Resume tab pulls the user's top public repos from GitHub and drafts a `## Projects` section the user can accept, edit, or discard.
2. One click loads the user's own public LinkedIn URL, converts headline / experience / education / skills into Markdown matching the existing resume style, and merges into the editor on Accept.
3. One click scrapes a portfolio / personal-site URL and proposes any additional project or experience bullets it finds.
4. Every enrichment run is a one-shot preview — nothing auto-saves, nothing auto-overwrites, and the final resume only lands in the DB when the user hits Save in the editor.

## Non-goals (v1)

- **Auto-refresh.** Importers are one-shot; the user reviews and accepts before anything persists. No background sync, no cron, no "keep my resume in sync with GitHub."
- **Scraping other people's LinkedIn profiles.** Strictly the user's own public page. Adapter rejects URLs that don't match the user's `linkedin_url` on the `users` row.
- **LinkedIn Learning, Recruiter, Sales Navigator, or logged-in LinkedIn data.** Public profile only, no login, no cookies.
- **Paid GitHub org / private-repo data.** Public `/users/<login>/repos` only. Token (optional) just raises the anonymous rate limit; we do not request private scopes.
- **Re-processing existing resume content.** Enrichment only proposes *additions*. It never rewrites the user's current base Markdown.

## User flow

1. On the Resume tab, a new "Enrich from sources" row sits above the editors with three buttons: **Import from GitHub**, **Import from LinkedIn URL**, **Import from portfolio URL**.
2. Clicking a button opens a lightweight wizard modal:
   - **Step 1 — Source:** input for GitHub username (pre-filled from `users.github_url`), LinkedIn URL (pre-filled from `users.linkedin_url`), or portfolio URL (pre-filled from `users.portfolio_url`). Optional "GitHub personal access token" field on the GitHub wizard — stored in `safeStorage`, reused across runs.
   - **Step 2 — Fetch:** progress indicator ("Fetching 6 repos…" / "Loading LinkedIn page…" / "Reading portfolio page…"). If fetch fails, an inline error with a **Paste raw HTML instead** escape hatch (useful when LinkedIn blocks the Playwright fetch).
   - **Step 3 — Parse:** Claude turns the raw input into Markdown fragments; the UI shows a preview.
   - **Step 4 — Review:** two-pane preview view (see [Preview UI](#preview-ui)). User toggles suggestions on/off and clicks **Accept** to merge into the editor, or **Discard** to close the wizard.
3. After Accept, the wizard closes; the Markdown editors now contain the merged content (unsaved). A banner above the editor says "Enriched from GitHub — review and Save to keep." The user reviews the full resume, optionally edits by hand, then hits **Save** — the existing Save flow creates a new `resume_versions` row as today.
4. If the user never hits Save, closing the tab discards the merged text (they get a confirm dialog first — same as current unsaved-changes behavior).

## Architecture

New module `apps/main/src/enrich/` (lives in `apps/server/src/enrich/` after the Phase 1c server refactor lands). Three adapters sharing a common shape:

```
apps/main/src/enrich/
├── types.ts          # RawContent, MarkdownFragment, Suggestion
├── github.ts         # fetch() via fetch(), toMarkdown() via Claude
├── linkedin.ts       # fetch() via Playwright, toMarkdown() via Claude
├── portfolio.ts      # fetch() via Playwright, toMarkdown() via Claude
└── merge.ts          # preview-diff logic shared across adapters
```

Each adapter exports:

```ts
export async function fetch(url: string, opts?: AdapterOpts): Promise<RawContent>;
export async function toMarkdown(session: AgentSession, raw: RawContent): Promise<MarkdownFragment>;
```

`RawContent` is adapter-specific JSON (repos array, parsed LinkedIn sections, cleaned portfolio DOM). `MarkdownFragment` is a stable shape the preview UI knows how to render:

```ts
type MarkdownFragment = {
  suggestions: Suggestion[];
};
type Suggestion = {
  id: string;                         // stable per-run; used for toggle state
  kind: 'section' | 'bullet';
  targetSection: 'Projects' | 'Experience' | 'Education' | 'Skills';
  insertionMode: 'append' | 'merge';  // append = add new section; merge = add bullet under existing section
  markdown: string;
  sourceRef: string;                  // human-readable provenance ("GitHub: owner/repo", "LinkedIn: Experience[0]")
};
```

The merge step (accepting selected suggestions) runs in `merge.ts`, NOT in the adapters. Adapters are dumb producers; the merger is the single owner of "how new Markdown gets stitched into the existing resume."

## API contracts

New HTTP routes (Phase 1c server style). All return JSON; auth via the existing optional bearer token.

| Method | Path                                | Body                                       | Response                        |
|--------|-------------------------------------|--------------------------------------------|---------------------------------|
| POST   | `/api/enrich/github/preview`        | `{ username, token? }`                     | `{ fragment: MarkdownFragment }` |
| POST   | `/api/enrich/linkedin/preview`      | `{ url }`                                  | `{ fragment: MarkdownFragment }` |
| POST   | `/api/enrich/linkedin/preview-html` | `{ html }` (escape hatch)                  | `{ fragment: MarkdownFragment }` |
| POST   | `/api/enrich/portfolio/preview`     | `{ url }`                                  | `{ fragment: MarkdownFragment }` |
| POST   | `/api/enrich/merge`                 | `{ base_md, fragment, accepted_ids[] }`    | `{ merged_md, all_skills_md }`  |

`preview` endpoints never touch the database. `merge` is pure — given existing `base_md` + selected suggestions, return the new Markdown. The client then drops the merged text into the editor; the existing `PUT /api/resume` is the only way content lands in the DB.

## GitHub adapter details

- **Endpoints:**
  - User repos: `GET https://api.github.com/users/<login>/repos?per_page=100&sort=updated` ([docs](https://docs.github.com/en/rest/repos/repos)).
  - Repo README: `GET https://api.github.com/repos/<owner>/<repo>/readme` ([docs](https://docs.github.com/en/rest/repos/contents#get-a-repository-readme)). The `content` field is base64-encoded UTF-8.
  - User profile (optional, for headline / bio): `GET https://api.github.com/users/<login>` ([docs](https://docs.github.com/en/rest/users/users)).
- **Rate limits:** 60 req/hour unauthenticated, 5,000 req/hour with a user-supplied personal access token ([docs](https://docs.github.com/en/rest/overview/resources-in-the-rest-api#rate-limiting)). Per-run worst case (1 + N repos + N READMEs for top N=6) = 13 requests. Anonymous is fine for occasional enrichment runs; the token field in the wizard is optional and raises the ceiling for users who run enrichment frequently.
- **Selection:** pull all repos, then filter — skip forks (`fork === true`), skip archived (`archived === true`), skip private (shouldn't appear anonymously; defensive check), skip repos with no description AND no README. Sort remaining by stargazer count descending, take top **N=6**. Configurable in a future pass; not exposed in the UI.
- **README handling:** base64-decode, strip markdown badges / shields.io images, drop frontmatter. If decoded length > 50 KB, truncate to the first 5 KB before passing to Claude. (A 50 KB README is either a huge book-length project or a binary blob; 5 KB is enough to summarize.)
- **Claude summarization:** one call per repo. Prompt: "Here is a GitHub repo (name, description, language, topics, stars, README). Write a single resume bullet in the user's voice preserving every *fact* from the README. Do not invent features, dates, collaborators, or metrics. If the README lists concrete tech (language, framework, service), include them. Return `{ bullet: string }`."
- **Output fragment:** one `Suggestion` per surviving repo, `targetSection: 'Projects'`, `insertionMode: 'append'` for the first suggestion (creates a `## Projects` section if the base doesn't have one) and `'merge'` for the rest.
- **Token storage:** reuses the Phase account-handling `credentials/vault.ts` infrastructure — encrypted via Electron `safeStorage`, stored as a single entry with domain `github.com` and a synthetic email placeholder. Token never crosses the IPC boundary in plaintext after the initial set; the server reads from the vault on each run.

## LinkedIn adapter details

- **Fetch:** Playwright headless Chromium navigates to the supplied URL. No login, no cookies, no browser context reuse. `page.goto(url, { waitUntil: 'domcontentloaded', timeout: 15000 })`. Wait for the main profile container (`main[role="main"]`) or timeout. Extract `page.content()` as the raw HTML; also capture `page.screenshot()` as a reference image shown in the preview.
- **Same-profile guard:** the adapter validates that the requested URL's slug matches `users.linkedin_url`'s slug (normalizing `/in/<slug>/` or `/in/<slug>`). If they don't match, return a 400 with "Only your own profile can be enriched." Surfaces in the wizard as an error banner.
- **Parse:** single Claude call. Prompt passes the cleaned HTML (strip `<script>`, `<style>`, and all SVGs first) and asks for structured JSON:
  ```json
  {
    "headline": "…",
    "experience": [{ "title": "…", "company": "…", "dates": "…", "bullets": ["…"] }],
    "education": [{ "school": "…", "degree": "…", "dates": "…" }],
    "skills": ["…"]
  }
  ```
  Prompt rule set: **"Never fabricate a date, title, employer, school, or degree. If a field isn't clearly visible in the HTML, return an empty string. Do not infer. Do not round. Do not translate."** The prompt includes a short few-shot example to pin the output shape.
- **Markdown emission:** a second Claude call converts the structured JSON into resume-style Markdown matching the user's existing headings (`## Experience`, `## Education`, `## Skills`). Each LinkedIn experience entry becomes a `Suggestion` with `targetSection: 'Experience'` and a sourceRef like `LinkedIn: Experience[2] — Acme Co`.
- **Anti-bot fallback:** if Playwright returns a login-wall, a 999 status, or an empty `main`, the adapter surfaces a clear error and the wizard shows the **Paste raw HTML** escape hatch (user opens the page in their own browser, View Source, pastes). The `/preview-html` route skips the fetch and goes straight to the parse step.
- **ToS note (prominent):** LinkedIn's [User Agreement](https://www.linkedin.com/legal/user-agreement) prohibits automated scraping. Fetching one's own public profile while logged out is a legal grey area (see *hiQ Labs v. LinkedIn*), but LinkedIn may block, rate-limit, or invalidate the user's account. The wizard's first screen shows a warning: "LinkedIn may block automated fetches. This tool only loads *your own* public profile — still, use at your own risk. If it fails, paste the HTML manually."

## Portfolio adapter details

- **Fetch:** Playwright headless, same pattern as LinkedIn but without the same-URL guard. `page.goto(url, { waitUntil: 'networkidle', timeout: 20000 })` to give SPAs time to render. Extract main-text content via Readability-style heuristics (drop nav / footer / scripts; keep `<main>` / `<article>` / largest text block). Fallback to full `page.content()` if Readability extraction yields < 200 chars.
- **Parse:** one Claude call. Prompt: "Here is a personal website. Extract anything that looks like work experience, side projects, roles, or skills. Return a list of candidate bullets in the user's voice, each with a note on confidence (`high` / `medium` / `low`). Do not invent. If the page is mostly prose with no clear structure, return an empty list."
- **Confidence surfacing:** suggestions carry a `confidence` field in the preview UI. `low`-confidence suggestions are off-by-default in the toggle list; `medium` and `high` default to on. The raw extracted text is always visible in a collapsible "Source text" panel so the user can verify.
- **Output fragment:** suggestions route to `Projects`, `Experience`, or `Skills` depending on Claude's classification. Any ambiguous ones land under `Projects` with a comment.

## Preview UI

New `EnrichPreview` component (`apps/renderer/src/components/EnrichPreview.tsx`):

- **Two panes, equal width on desktop, stacked on narrow viewports.**
  - **Left:** current `base_md` rendered as syntax-highlighted Markdown (read-only).
  - **Right:** list of proposed additions. Each `Suggestion` renders as a card with:
    - A checkbox (toggle accept/reject).
    - The bullet or section Markdown, pretty-rendered.
    - The `sourceRef` label in small type ("GitHub: kris/expense-tracker", "LinkedIn: Experience[0]").
    - For portfolio adapter, a confidence pill (`high` / `medium` / `low`).
- **Footer bar:** count of selected suggestions, plus **Accept and merge** and **Discard** buttons. Accept pipes the selected IDs into `/api/enrich/merge` and replaces the editor content with the response. Discard closes the wizard.
- **No inline editing.** The preview is read-only; users edit the merged Markdown in the main editor after Accept.
- **Never auto-overwrites.** Merge is append-only — a new `## Projects` section is added if absent, and new bullets are appended under existing sections. Existing bullets are never removed or rewritten.

## Fabrication safeguards

- **Prompt-level:** every Claude call in this phase uses the same strict fabrication preamble used by `parse-resume.ts` and `tailor-resume.ts`. No invented dates, titles, employers, schools, degrees, metrics, or technologies.
- **Post-merge guard:** after `merge.ts` produces `merged_md`, run the existing `checkFabrication(merged_md, { basis: base_md + rawSourceText })` helper (from `apps/main/src/agent/tools/fabrication-guard.ts`). The `basis` is the concatenation of the user's existing Markdown plus the raw source material (README texts, LinkedIn structured JSON, portfolio extracted text). If the guard flags any new named entity absent from both the base and the source, surface a warning banner in the editor: "Enrichment introduced terms not found in your source material: X, Y. Please verify before saving."
- **Non-blocking but loud.** The user can still Save with warnings; the warning is a toast + a subtle highlight on the affected bullets. We bias toward letting the user decide (they know their own career).
- **Provenance retained.** The `sourceRef` from each suggestion is stored as a Markdown comment next to merged bullets (`<!-- source: GitHub kris/expense-tracker -->`) so a later phase can reprocess or unwind the merge if needed. Comments are stripped on PDF render.

## Schema

**No changes.** Enrichment runs end in the editor; saving uses the existing `PUT /api/resume` endpoint which creates a new `resume_versions` row the normal way. The optional GitHub token stores in the existing `safeStorage` vault (see Phase account-handling) — no new tables, no new columns.

## Testing

- **Unit — GitHub parser:** fixtures under `tests/fixtures/enrich/github/` with recorded JSON responses for `/users/<login>/repos` and `/repos/<owner>/<repo>/readme`. Test:
  - Fork filtering.
  - Archived filtering.
  - README length truncation (feed a 60 KB README, assert the 5 KB slice).
  - Star-sort + top-N selection.
  - `toMarkdown` via a `FakeAgentSession` that returns a canned bullet — assert the resulting `Suggestion[]` shape and `sourceRef` values.
- **Unit — LinkedIn parser:** saved-HTML fixture of the user's public profile under `tests/fixtures/enrich/linkedin/profile.html`. Test:
  - Same-profile guard rejects mismatched URLs.
  - Structured JSON extraction via `FakeAgentSession` with a canned response.
  - `toMarkdown` produces expected `## Experience` and `## Education` Suggestions.
  - Empty-body / login-wall HTML triggers the "paste raw HTML" fallback message.
- **Unit — Portfolio parser:** fixture under `tests/fixtures/enrich/portfolio/index.html`. Test:
  - Readability extraction picks `<main>` content.
  - Low-confidence suggestions default to off.
- **Unit — merger:** given a base Markdown and selected suggestions, asserts the output Markdown — section creation, bullet appending, no duplicate sections.
- **Integration — full enrich:** end-to-end test driving `POST /api/enrich/github/preview` → `/merge` with `FakeAgentSession`. Mocks `global.fetch` to serve GitHub fixtures. Asserts `MarkdownFragment` and merged output bit-for-bit against a golden file.
- **Integration — LinkedIn fallback:** fakes a Playwright timeout; asserts the wizard receives a "fetch failed" response and the `/preview-html` path still works with the saved HTML fixture.

## Risks

1. **LinkedIn anti-bot blocks the fetch.** Playwright without cookies is trivially detectable; LinkedIn may return a login wall or a 999 status even for public URLs. Mitigation: ship the **Paste raw HTML** escape hatch from day one so the feature degrades gracefully. Document the limitation in the wizard. No workaround that avoids this beyond having the user log in — which we don't do.
2. **LLM fabrication on summarization.** Claude may invent a plausible-sounding metric ("increased throughput by 30%") when summarizing a repo README. Mitigation: strict preamble, post-merge fabrication guard, diff-preview UI, per-bullet `sourceRef`. The user sees every bullet before it merges and every merged bullet before it saves.
3. **GitHub rate limit surprises.** Anonymous 60 req/hour is easy to hit when debugging. Mitigation: optional user token field (5,000 req/hour), clear error message with remaining-quota from the `X-RateLimit-Remaining` response header.
4. **Portfolio HTML is wildly heterogeneous.** Parsing a hand-rolled personal site is inherently flaky. Mitigation: `confidence` surfacing, raw source text always visible, deferred to v1.5 so it doesn't block a working GitHub + LinkedIn launch.
5. **Stored GitHub token compromise.** Low-severity (public-repo scope only) but still sensitive. Mitigation: reuse the `safeStorage` vault from the account-handling phase; the token never lands in SQLite or logs.

## Scope for v1

**Ship GitHub first.** It's the most reliable path — a stable public JSON API, predictable structure, no anti-bot friction. The wizard's **Import from GitHub** button is the only one enabled in v1; the other two show "Coming soon" tooltips.

**v1.1 — LinkedIn.** Once the preview + merge UI is exercised against GitHub, enable the LinkedIn adapter. Gate on: (a) Playwright fetch works against the maintainer's own profile, (b) the paste-HTML fallback is tested end-to-end, (c) the same-profile guard is covered by a unit test.

**v1.5 — Portfolio.** Last, because portfolio HTML has the widest variance. Gate on: (a) v1.1 shipped and stable, (b) at least 3 maintainer personal-site fixtures parse cleanly in tests, (c) low-confidence suggestions default off and the UX makes it obvious.

## Open questions

None blocking. GitHub-first scoping, Markdown-only output, and append-only merging are locked in.
