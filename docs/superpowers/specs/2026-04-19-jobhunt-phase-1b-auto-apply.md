# JobHunt Phase 1b — Auto-Apply with Review Queue

- **Date:** 2026-04-19
- **Status:** Approved (user confirmed scope)
- **Builds on:** [Phase 1a](2026-04-17-jobhunt-desktop-app-design.md), [Phase 1c (deferred)](2026-04-19-jobhunt-phase-1c-server-refactor-upload-ats.md)

---

## Overview

Extend the current flow so that after tailoring + PDF rendering, JobHunt navigates to the job's apply form (headless Chromium), reads the DOM, fills every field it can match from the user's profile and tailored resume, uploads the PDF, and **pauses at the Submit button**. A new panel on Job Detail shows a screenshot of the filled form, lists every filled field with its value, flags anything it couldn't fill, and has a single **Submit application** button that actually clicks submit.

## Goals

1. After Apply, the job reaches a `ready_to_submit` state with the form pre-filled in a kept-alive Playwright page.
2. User reviews a screenshot + structured field summary on Job Detail, clicks Submit, and the application is submitted on the real site using your Claude Max session's browser context.
3. Every sensitive field (work authorization, legal questions, demographics) is pre-answered from your saved profile — NOT hallucinated by Claude.
4. Open-ended fields (e.g., "Why do you want this job?") are flagged as unfilled with a UI passthrough so the user can type their own answer.
5. Zero ongoing cost. No API key. Claude calls route through the local `claude` CLI.

## Non-goals (v1)

- **Full-auto mode.** Every application pauses at Submit. Full-auto comes in a later phase once review-queue reliability is proven.
- **Cover letter generation.** Deferred.
- **Multi-page form walkthroughs** (Workday). v1 targets single-page forms; multi-page handling is a later phase.
- **LinkedIn Easy Apply.** Its UI is unusual; deferred.
- **"Apply" link detection when the URL is an aggregator.** v1 assumes the URL already points to a page with a form. If not, the user gets a clear error.
- **Auto-submit failure recovery.** If submit fails mid-flow, the user reads the error and retries manually.

## User flow

1. User pastes a job URL on the Applications tab and clicks Apply. *(already works)*
2. JobHunt extracts JD, tailors the resume, renders the PDF. *(already works)*
3. **NEW:** JobHunt opens the same URL in a persistent Playwright page, reads the form DOM, fills every mappable field from the user's profile + resume, uploads the tailored PDF, captures a screenshot, and identifies the Submit button. Updates the job's status to `ready_to_submit`.
4. **NEW:** Job Detail now shows two panels:
   - Top: tailored resume + PDF link (as today).
   - **Bottom:** "Review & submit" — screenshot image, table of filled fields (label → value), list of unfilled fields with optional inline text inputs (the user types missing values, the browser fills them live), and a big "Submit application" button.
5. **NEW:** User clicks Submit → Playwright clicks the form's submit button → JobHunt waits for navigation, captures outcome (success or error text), stores it on the application, and surfaces a success / failure banner.
6. If the user never clicks Submit, the kept-alive page is abandoned after 30 minutes or when the app quits. The application row stays in `ready_to_submit` so the user can revisit and try again later.

## User profile

New columns on `users` (schema v2 migration):

| Column | Purpose | Default |
|---|---|---|
| `phone` | Phone number | `''` |
| `location` | City, State (e.g., "New York, NY") | `''` |
| `linkedin_url` | Full LinkedIn profile URL | `''` |
| `github_url` | Full GitHub profile URL | `''` |
| `portfolio_url` | Personal site / portfolio URL | `''` |
| `work_auth_status` | `'citizen' \| 'permanent_resident' \| 'visa' \| 'international_student' \| 'other' \| ''` | `''` |
| `needs_sponsorship` | `'no' \| 'yes' \| ''` | `''` |
| `preferred_start` | Free text (e.g., "May 2026", "Immediately") | `''` |
| `willing_to_relocate` | `'yes' \| 'no' \| 'remote_only' \| ''` | `''` |
| `pronouns` | Free text | `''` |

**Demographic questions (veteran status, race/ethnicity, gender, disability) are NOT stored.** Claude's form-fill tool always answers these as "Decline to self-identify" / "Prefer not to answer" by default — the user can override in the Review panel before submitting.

New UI: **Profile** tab in the nav between Resume and (implicit) Dashboard. Simple form with the 10 fields above, a "Save profile" button, and a small explainer that these values get used to fill application forms.

## `fill_form` agent tool

Signature:

```ts
fillForm(session: AgentSession, ctx: {
  browserPage: Page;                // open Playwright Page with the form loaded
  user: UserProfile;                 // the 10 fields above + name + email
  resumeMd: string;                  // tailored markdown (so Claude knows context)
  tailoredPdfPath: string;           // to upload for file-input fields
  jobTitle: string; jobCompany: string; jdText: string;
}): Promise<{
  filled: Array<{ label: string; value: string; selector: string }>;
  unfilled: Array<{ label: string; selector: string; reason: 'sensitive' | 'open_ended' | 'unknown_type' | 'no_value' }>;
  screenshotPath: string;
  submitSelector: string | null;    // CSS selector of the submit button — or null if none found
}>;
```

Internal steps:

1. Extract a structured representation of all form fields from the page DOM: `{ selector, label, type, placeholder, options? }[]`.
2. Single Claude call ("fill this form"): pass profile + resume + JD + field list, receive JSON `{ fills: Array<{selector, value}>, skip: Array<{selector, reason}>, submitButtonSelector: string }`.
3. For each `fill`, Playwright types/selects the value.
4. For file inputs (resume upload), Playwright sets the tailored PDF file directly.
5. Screenshot the filled page → `<userData>/screenshots/apply-<app_id>.png`.
6. Return the structured summary.

## Page lifecycle

Apply flow ends with a Playwright `Page` still open, waiting for the user to click Submit in our UI. We track these pages in an in-memory registry:

```ts
const pendingSubmits = new Map<number, {
  page: Page;
  submitSelector: string | null;
  createdAt: number;
}>();
```

Keyed by `application_id`. Opens on successful `fill_form`. Cleared on submit, on app quit, and by a 30-minute TTL reaper.

## Submit flow

New IPC: `application:submit({ application_id })` →

1. Look up the pending entry. If missing (TTL expired or app was restarted), return an error telling the user to re-run Apply.
2. If the user passed inline values for unfilled fields, fill them now via Playwright.
3. If `submitSelector` is null, error ("couldn't find the Submit button; please submit manually").
4. Click the submit button. Wait for navigation or a known success/error pattern (URL change, a `.success` element, etc. — start with navigation-based detection).
5. Capture the post-submit URL + page title as the outcome.
6. Update `applications` row: `outcome = 'submitted'` (or error text), `submitted_at = now()`.
7. Update `jobs.status` to `submitted` (new status value).
8. Clear `pendingSubmits` entry. Close the page.
9. Return `{ ok: true, outcome }`.

## Schema v2 migration

```sql
-- users: add profile columns
ALTER TABLE users ADD COLUMN phone TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN location TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN linkedin_url TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN github_url TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN portfolio_url TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN work_auth_status TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN needs_sponsorship TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN preferred_start TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN willing_to_relocate TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN pronouns TEXT NOT NULL DEFAULT '';

-- applications: auto-apply artifacts
ALTER TABLE applications ADD COLUMN filled_fields_json TEXT;      -- already declared in v1 schema
ALTER TABLE applications ADD COLUMN screenshot_path TEXT;
ALTER TABLE applications ADD COLUMN apply_form_url TEXT;
```

New `jobs.status` enum value: `ready_to_submit`, `submitted`.

## File structure delta

```
apps/main/src/
├── agent/tools/
│   └── fill-form.ts                  # NEW
├── db/repositories/
│   └── users.ts                      # NEW (extract from inline SQL; add profile getters/setters)
├── flows/
│   ├── apply-to-job.ts               # EXTEND — call fill_form after rendering PDF
│   └── submit-application.ts         # NEW
├── browser/
│   └── pending.ts                    # NEW — page registry with TTL

apps/renderer/src/
├── pages/
│   ├── Profile.tsx                   # NEW
│   └── JobDetail.tsx                 # EXTEND — review panel
├── components/
│   └── ReviewPanel.tsx               # NEW
```

## Testing

- Unit: `fillForm` with a FakeAgentSession returning a scripted `{fills, skip, submitButtonSelector}`, Playwright against a local fixture form.
- Unit: page-registry TTL reaper.
- Integration: end-to-end against a fixture HTML form with name/email/phone/resume-upload fields. FakeAgentSession for Claude calls.

## Risks

- **Submit detection.** Knowing when a submit "worked" is inherently site-specific. v1 uses navigation + URL change. Greenhouse/Lever show a success page → URL changes. Workday shows a modal → doesn't change URL. Mitigation: if no navigation within 30s, capture the post-click DOM and surface it for user judgment.
- **Field-label mapping ambiguity.** "Phone" vs "Mobile phone" vs "Contact number" — Claude should handle. If it fills the wrong field, the user sees it in the review panel before submitting and can fix.
- **Page stays open too long.** If user is slow, the TTL reaps the page. Retry = re-run Apply on the same job. Idempotent because we only UPDATE the application row, not INSERT a new one.
- **Sensitive-question answers.** By contract, Claude NEVER guesses work-auth / legal / demographic answers. These come from the user profile or default to "Decline to answer." Defense-in-depth: the fill prompt includes a strict rule + the UI makes it easy to edit before submit.
