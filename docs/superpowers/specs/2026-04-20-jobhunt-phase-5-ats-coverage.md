# JobHunt Phase 5 — ATS Coverage Expansion (LinkedIn Easy Apply + Workday + Multi-page Fallbacks)

- **Date:** 2026-04-20
- **Status:** Draft (design proposal)
- **Builds on:** [Phase 1b auto-apply](2026-04-19-jobhunt-phase-1b-auto-apply.md), [Account handling](2026-04-20-jobhunt-account-handling.md)

---

## 1. Overview

Phase 1b shipped a single-shot apply flow that classifies the landing page, fills it once, and registers a pending submit. It works well on Greenhouse, Lever, and Ashby because those ATSs put the entire application on one page. It falls over on LinkedIn Easy Apply (modal wizard, distinctive DOM, session-gated), on Workday (customized multi-page wizard behind an account-creation gate, highly generated DOM), and on any other site whose form happens to span multiple pages with intermediate "Next" buttons. Phase 5 generalizes the fill flow into a `classify → fill → advance` loop, introduces a per-ATS adapter layer for fast-path quirks, and adds dedicated adapters for LinkedIn Easy Apply and Workday. Greenhouse/Lever/Ashby continue to work — they simply become 1-step traversals of the new loop.

## 2. Goals

1. **LinkedIn Easy Apply** — successfully auto-apply on well-formed Easy Apply postings. v1 target: **80% success rate** on a hand-curated list of Easy Apply postings across SWE / Data roles.
2. **Workday** — successfully auto-apply across the multi-page wizard, including the account-creation gate. v1 target: **50% success rate** (Workday's per-tenant DOM variance makes full coverage unrealistic in v1).
3. **Arbitrary multi-page forms** — any ATS that uses a Next / Continue button between pages is handled by the generic multi-page handler without a dedicated adapter.
4. **No regressions** — every existing single-page application (Greenhouse, Lever, Ashby) continues to work unchanged.
5. **Observability** — the user can see which wizard step JobHunt is on (e.g., "Filling form · Step 3 of 5 · Education"), and the Review panel shows per-step screenshots.

## 3. Non-goals

- **iCIMS, Taleo, Brassring, and other legacy ATSs.** Rare in CS / SWE job markets. Deferred to a later phase if demand emerges.
- **Human-in-the-loop interventions for every step.** The whole point is automation. The existing account-handling modals remain the only interactive pauses; they fire only on login / signup / verification-code pages, not on every step of a wizard.
- **"Apply via company website" link following.** If a LinkedIn post doesn't offer Easy Apply and requires clicking through to a company career site, Phase 5 still relies on Phase 1b's assumption that the URL points directly at a form (or at least at a reachable landing page).
- **CAPTCHA and anti-bot defeat.** If LinkedIn or Workday throws a CAPTCHA, surface the browser (existing `JOBHUNT_HEADFUL=1` opt-in) and pause — same behavior as Phase 1b.

## 4. The multi-page problem

Today, `fillForm` reads the DOM once, submits a single Claude call, fills every field, and returns a single `submitSelector`. The apply flow then registers a pending submit and waits for the user to click Submit in the UI. This model assumes the entire application is visible on one page.

A multi-page form looks like this instead:

```
Page 1 (Personal Info)   →  [ Continue ]  →  Page 2 (Experience)
Page 2 (Experience)      →  [ Continue ]  →  Page 3 (Voluntary Disclosures)
Page 3 (Voluntary Disc.) →  [ Continue ]  →  Page 4 (Review)
Page 4 (Review)          →  [ Submit ]    →  Success
```

Between each page there is a Next / Continue button that gates progression on client-side validation. `fillForm`'s single-shot model cannot traverse these transitions.

**Solution:** replace the single `fillForm` call with a loop that classifies each page, fills the visible fields, clicks Next if there is one, and re-enters classification — terminating when the classifier signals the final step (in which case the flow registers a pending submit exactly like today) or when the page transitions to an unexpected state (login, code, unknown).

## 5. Extended classifier

`classify_page` gains a new kind: `"application_step"`. The returned shape becomes:

```ts
type Classification =
  | { kind: 'login' | 'signup' | 'verification_code' | 'sso_only' | 'unknown'; /* existing fields */ }
  | { kind: 'application'; /* existing fields — legacy single-page */ }
  | {
      kind: 'application_step';
      is_final_step: boolean;
      next_selector?: string;           // required when is_final_step === false
      submit_selector?: string;         // required when is_final_step === true
      progress_indicator?: string;      // selector for a "Step N of M" text element, if visible
      progress_label?: string;          // resolved text (e.g., "Step 3 of 5", "Education")
      confidence: number;
    };
```

**When the classifier emits `application` (legacy kind):** treated as a 1-step form and registered for pending submit immediately — identical to Phase 1b. This keeps the old path alive and lets the loop converge in a single iteration for single-page ATSs.

**When the classifier emits `application_step` with `is_final_step: false`:** the loop fills the form, clicks `next_selector`, waits for navigation or DOM-settle, and re-classifies.

**When the classifier emits `application_step` with `is_final_step: true`:** the loop fills the form, registers `submit_selector` as the pending submit, and breaks out of the loop. User then clicks Submit in the Review panel as today.

**Safety ceiling:** the loop caps at `MAX_STEPS = 8`. Any real-world application wizard fits within 8 pages; more than that signals a loop bug.

## 6. LinkedIn Easy Apply specifics

**Detection.** The job post page shows a button matching `button.jobs-apply-button` with visible text containing "Easy Apply". The per-ATS adapter `linkedin-easy-apply.ts` matches when the URL is on `linkedin.com/jobs/view/` AND that button is present.

**Wizard shape.** On click, LinkedIn opens a modal overlay identified by `#jobs-apply-unified-modal`. Each step of the wizard lives inside that modal. Each intermediate step has a **"Continue"** button (not "Next"). The final step's heading is "Review your application" and the button text is **"Submit application"**.

**Session required.** LinkedIn Easy Apply does not work without a logged-in LinkedIn account. The adapter first runs the generic login classifier — if the page is not yet authenticated, it falls into the existing `handle_login` path keyed on `linkedin.com`. After authentication, the adapter retries.

**Common fields.** Easy Apply typically asks for: phone number, resume (file upload — usually pre-populated from the LinkedIn profile but the adapter replaces it with the tailored PDF), email, "How did you hear about us?", optional follow-the-company checkbox, and screener questions (yes/no or short-answer, often mandatory).

**Per-adapter quirks.**
- The "Follow [Company] to stay up to date with jobs" checkbox is on by default. The adapter **unchecks** it unless the user opts in via a settings flag.
- Some steps are conditionally skipped based on earlier answers; the step loop handles this naturally because it just re-classifies after each Continue click.
- Screener questions are often dealbreakers (e.g., "Do you have 5+ years of React experience?"). Phase 1b's rule — Claude does NOT hallucinate answers to work-auth / legal / demographic questions — extends here: screener questions marked as `unknown_type` surface in the Review panel for user input before Submit.

**Files.**
- `apps/main/src/flows/ats-adapters/linkedin-easy-apply.ts` — new fast-path adapter.
- `apps/main/src/flows/ats-adapters/index.ts` — adapter registry.

## 7. Workday specifics

**Detection.** URLs match `^https://[^/]+\.wd\d+\.myworkdayjobs\.com/`. The Workday adapter matches on host.

**Account gate.** The first page is always either Sign In or Create Account, never the application form directly. The adapter reuses `handle_login` / `handle_signup` from Phase 1a account-handling; the existing credential vault stores the per-domain credentials so returning users skip the gate.

**Wizard shape.** After sign-in, Workday's wizard has 4–6 pages in a typical sequence:

1. **My Information** (name, address, phone, how-did-you-hear)
2. **My Experience** (work history, education — often autofillable from resume upload)
3. **Application Questions** (role-specific screeners; varies by tenant)
4. **Voluntary Disclosures** (EEO, veteran, disability — JobHunt always defaults to "Decline" / "Prefer not to answer" per Phase 1b contract)
5. **Review** (read-only summary)
6. **Submit**

**DOM obfuscation.** Workday renders a deeply nested component tree with auto-generated `data-automation-id` attributes that change per tenant, and class names like `wd-popup-content-sizer`. The adapter does NOT hard-code selectors — it delegates field-mapping to the generic classifier + fillForm pipeline. The adapter's job is (a) match the host, (b) pre-wire login/signup, (c) encode the known page sequence so the classifier's `progress_label` can be enriched (e.g., map URL path `/task/My_Experience` to "Experience" even if Workday's UI doesn't expose a clear heading), (d) forbid the "Save for Later" button (see Adapter quirks below).

**Resume parsing.** Workday often offers a "Autofill with Resume" button early in the wizard. The adapter clicks this, uploads the tailored PDF, waits for Workday's parser to populate downstream fields, then proceeds to fillForm which only fills what's still empty.

**Resume mid-wizard.** If JobHunt crashes or is quit mid-Workday-application, the cookie jar persists (we use a persistent Playwright context). On restart, re-running Apply on the same URL lands the user back on whichever wizard step they'd reached. The Workday adapter's page sequence knowledge lets it recognize a mid-wizard landing and pick up without starting over.

**Per-adapter quirks.**
- The "Save for Later" / "Save as Draft" button is present on many Workday steps. The adapter **never** clicks it — that would trap the application in a drafts folder. Only Continue / Next / Submit are valid advance actions.
- Voluntary Disclosures is treated as a step where all sensitive fields default to "Decline". The user sees these in the Review panel and can override before Submit.

**Files.**
- `apps/main/src/flows/ats-adapters/workday.ts`

## 8. Adapter interface

```ts
export interface AtsAdapter {
  name: string;                                    // e.g., "linkedin-easy-apply"
  matches(ctx: { url: string; html: string }): boolean;
  run(ctx: ApplyContext): Promise<ApplyOutcome>;
  enabled(settings: UserSettings): boolean;        // per-ATS disable toggle
}
```

Adapters live in `apps/main/src/flows/ats-adapters/`. They're registered in `ats-adapters/index.ts` as an ordered array:

```ts
export const adapters: AtsAdapter[] = [
  linkedinEasyApplyAdapter,
  workdayAdapter,
  // Fallthrough: generic handler — always matches, runs last.
  genericMultiPageAdapter,
];
```

The flow iterates adapters in order, calling `.matches()`; the first adapter that returns true AND is `.enabled()` handles the application. The generic handler always matches, so there's always a fallback.

## 9. Generic multi-page handler

Replaces Phase 1b's single `fillForm` call in `apply-to-job.ts`. Pseudocode:

```ts
async function runGenericFlow(ctx: ApplyContext): Promise<ApplyOutcome> {
  let step = 0;
  let lastSnapshot: string | null = null;
  const stepRecords: StepRecord[] = [];

  while (step < MAX_STEPS) {
    step += 1;
    const classification = await classifyPage(ctx);

    switch (classification.kind) {
      case 'login':
        await handleLogin(ctx, classification);
        continue;
      case 'signup':
        await handleSignup(ctx, classification);
        continue;
      case 'verification_code':
        await handleCode(ctx, classification);
        continue;

      case 'application_step': {
        emitProgress({ stage: 'filling', step, label: classification.progress_label });
        const fillResult = await fillForm(ctx, { stepHint: classification });
        stepRecords.push({
          step,
          url: ctx.page.url(),
          filled: fillResult.filled,
          unfilled: fillResult.unfilled,
          screenshot_path: fillResult.screenshotPath,
          progress_label: classification.progress_label,
        });

        if (classification.is_final_step) {
          registerPending(ctx.applicationId, {
            page: ctx.page,
            submitSelector: classification.submit_selector!,
          });
          return { status: 'ready_to_submit', steps: stepRecords };
        }

        // Detect no-forward-progress: same URL + same DOM twice in a row.
        const snapshot = await computeSnapshot(ctx.page);
        if (snapshot === lastSnapshot) {
          return { status: 'error', reason: 'no_forward_progress', steps: stepRecords };
        }
        lastSnapshot = snapshot;

        await ctx.page.click(classification.next_selector!);
        await waitForAdvance(ctx.page);  // navigation or DOM-settle
        continue;
      }

      case 'application': {
        // Legacy single-page: 1-step traversal.
        const fillResult = await fillForm(ctx);
        stepRecords.push({ step, url: ctx.page.url(), ...fillResult });
        registerPending(ctx.applicationId, { page: ctx.page, submitSelector: fillResult.submitSelector });
        return { status: 'ready_to_submit', steps: stepRecords };
      }

      case 'sso_only':
        return { status: 'error', reason: 'sso_required' };

      case 'unknown':
        return { status: 'error', reason: 'unknown_page', steps: stepRecords };
    }
  }

  return { status: 'error', reason: 'max_steps_exceeded', steps: stepRecords };
}
```

**Key invariants:**
- Every iteration either (a) advances to a new step, (b) completes and registers a pending submit, or (c) errors out.
- `lastSnapshot` compares URL + a stable hash of the DOM to detect infinite loops where clicking Next fails silently (validation error that the classifier missed).
- `waitForAdvance` waits for either a `networkidle` + URL change OR a main-content DOM mutation, whichever fires first, with a 15s timeout.

## 10. Progress-indicator awareness

When the classifier reports a `progress_indicator` selector and a resolved `progress_label`, the apply-progress stream emits it. The renderer's `ApplyProgress` component already has four stages (extract, tailor, PDF, fill); the "Filling form" stage now accepts an optional secondary line:

```
[=====>                     ] Filling form
  Step 3 of 5 · Education
```

Implementation: a new `filling_step` progress event carries `{ step, total?, label }` and the component renders the secondary line when `stage === 'filling'`.

## 11. File-upload within a step

No change. The existing `setInputFiles` logic in `fillForm` works per-step because each step's DOM is read fresh when `fillForm` is called for that step. If step 1 has the resume upload and step 2 has a portfolio upload, each fill call handles only its own page's file inputs.

## 12. Data persistence between steps

All wizard state lives on the server side of the Playwright Page — cookies, hidden inputs, CSRF tokens, session storage — and survives URL changes because the Playwright context persists through the entire run. JobHunt maintains no client-side state between steps: each iteration re-reads the DOM and re-classifies. This is deliberately stateless so a crash mid-wizard can resume simply by re-running Apply on the same URL; the cookies already encode the session position.

The only server-side artifact between steps is the accumulating `stepRecords` array, which is flushed to SQLite on terminal outcomes (both success-registered-for-submit and error).

## 13. Review-panel enhancements

When `stepRecords.length > 1`, the Review panel shows a step selector (tabs or a horizontal carousel) above the screenshot. Each step renders:
- The screenshot for that step.
- The step's filled fields, grouped under its `progress_label` heading.
- The step's unfilled fields (editable inputs).

When `stepRecords.length === 1` (all legacy single-page cases), the panel renders exactly as today — one screenshot, one field table, one submit button. Visual parity matters because it's the 90% case.

The Submit button stays global — one click submits the whole wizard. Internally, submit still clicks the one `submitSelector` registered on the final step; there's no re-traversal.

## 14. Schema (v9 migration)

```sql
-- applications: replace single-page artifacts with a per-step JSON array
ALTER TABLE applications ADD COLUMN steps_json TEXT NULL;
-- Existing columns kept for back-compat and legacy reads:
--   screenshot_path         (populated as steps_json[0].screenshot_path for 1-step)
--   filled_fields_json      (populated as steps_json[0].filled for 1-step)
```

`steps_json` shape:

```json
[
  {
    "step": 1,
    "url": "https://...",
    "filled_fields": [{ "label": "...", "value": "...", "selector": "..." }],
    "unfilled_fields": [{ "label": "...", "selector": "...", "reason": "open_ended" }],
    "screenshot_path": "/Users/.../screenshots/apply-123-step1.png",
    "progress_label": "Personal Information"
  },
  { "step": 2, "url": "...", "filled_fields": [...], "screenshot_path": "...", "progress_label": "Experience" }
]
```

Single-page applications store a length-1 array. This keeps one code path for all reads.

**Migration.** v9 adds the column nullable. A small read-side shim: if `steps_json` is null, synthesize a 1-element array from the legacy `screenshot_path` + `filled_fields_json`. Write-side always populates `steps_json` going forward.

## 15. UI: apply progress (continued)

The four stages remain:

1. Extracting JD
2. Tailoring resume
3. Rendering PDF
4. Filling form

Stage 4 now has a secondary line — the current wizard step. It updates in real time as the loop advances. When the wizard is single-page, the secondary line is omitted (no change from today's UX).

## 16. Per-ATS fast-path adapters

**v1 ships two adapters:**

- **LinkedIn Easy Apply** — matches `linkedin.com/jobs/view/` + visible Easy Apply button. Adds modal-open action, unchecks follow-company, recognizes "Continue" vs "Submit application" text. Delegates actual fill to `fillForm`.
- **Workday** — matches `*.wd*.myworkdayjobs.com`. Adds forced login/signup entry, clicks "Autofill with Resume" if present, enforces no-Save-for-Later rule, maps URL paths to step labels, delegates fill to `fillForm`.

**Not shipped in v1:** per-ATS adapters for Greenhouse, Lever, Ashby. Those already work via the single-page `kind === 'application'` code path, which now becomes a 1-step traversal of the new loop for free. No regression, no duplicated code.

**Settings toggles.** Each adapter exposes an `enabled(settings)` check. The Settings page gains a "Auto-apply sources" section:

- [x] LinkedIn Easy Apply
- [x] Workday
- [x] Generic multi-page fallback

Unchecking LinkedIn, for example, makes the LinkedIn adapter skip itself; the flow falls through to the generic handler, which in practice bails with `sso_only` / `unknown` because LinkedIn without the special-case handler doesn't present a standard form. Result: JobHunt shows a "this site needs manual application" error for LinkedIn jobs. This is the intended opt-out.

## 17. Failure modes

| Symptom | Detection | Handling |
|---|---|---|
| Step loop no-forward-progress | `snapshot === lastSnapshot` after click | Error out, save screenshot of stuck page, include in Review panel for user diagnosis. |
| Max steps exceeded | `step >= MAX_STEPS` | Error out with all accumulated step records. |
| Network timeout mid-step | `waitForAdvance` exceeds 15s | Retry the advance once after a 2s backoff; if it fails again, error out. |
| Classifier returns low confidence | `classification.confidence < 0.5` | Log warning, proceed anyway (conservative — the fill will just stop if truly unknown). |
| Adapter matches but `.run()` throws | Normal exception | Flow logs the error, falls through to generic handler as a last resort. |
| LinkedIn rate-limit / challenge page | Classifier returns `unknown` with "security verification" text, OR adapter detects `li-challenge` class | Throttle (see Risks §18), error out with `rate_limited` reason. |
| Workday "session expired" mid-wizard | Next-click lands on a login page again | `handle_login` re-auths, then `applyToJob` re-runs from the start (Workday's wizard is cookie-resumable). |

All error reasons are enumerated so the UI can render a specific message per kind rather than a generic "apply failed".

## 18. Testing

**Unit tests.**
- Extended classifier: given representative HTML fixtures for LinkedIn modal, Workday "My Information", Workday "Review", a generic 3-page form, and a single-page Greenhouse form, assert the classifier emits the right `kind`, `is_final_step`, and selector fields.
- Multi-step loop: drive the loop with a `FakeAgentSession` that returns scripted classifications and a `FakePage` that records clicks and advances. Assert the loop terminates in the right state (ready_to_submit / error).
- Snapshot de-duplication: loop detects no-forward-progress and errors out.
- Adapter registry: adapter-order precedence; first match wins; disabled adapters are skipped.

**Integration tests.**
- A fake 4-page Workday-style form (static HTML fixtures served locally) drives the generic handler through all four pages and registers the final submit.
- A fake LinkedIn Easy Apply modal (static HTML with the modal DOM structure) drives the LinkedIn adapter.
- A fake single-page Greenhouse form to confirm the legacy path still works as a 1-step traversal.

**Real-site smoke tests.**
- Manual, pre-release: one real Easy Apply job, one real Workday job, one real Greenhouse job. Captured via `JOBHUNT_HEADFUL=1`. Recorded in a short internal release checklist.

## 19. Risks

- **(R1) LinkedIn actively fights automation** even on logged-in accounts. Aggressive use triggers rate-limits, security challenges, and account suspension. **Mitigation:** throttle to a **global 1 Easy Apply per 5 minutes** across all LinkedIn jobs. Surface a countdown in the UI when the user triggers back-to-back LinkedIn applies. Detect LinkedIn challenge pages and back off for 24h.
- **(R2) Workday tenant DOM variance** means the adapter is inherently brittle — a tenant's customization can break the step-label mapping or the "Autofill with Resume" button location. **Mitigation:** the adapter is additive, not replacement. If any adapter-specific step fails, the generic `classify → fillForm → advance` loop still runs because it doesn't depend on adapter-side selectors. Worst case: Workday applications fall back to the generic handler and still succeed; best case: adapter's hints improve the progress labels and DOMs the user sees.
- **(R3) 8-step ceiling** could be hit on very long Workday applications (rare, but exists). **Mitigation:** the ceiling is configurable per-adapter via `adapter.maxSteps` (default 8, Workday can override to 12). The UI shows step N / M so users notice if they're near the ceiling.
- **(R4) LinkedIn Terms of Service.** Automating Easy Apply is in a gray zone relative to LinkedIn's ToS (§8.2 of the User Agreement prohibits "using any automated means to access Services for any purpose"). This is a **user-facing policy risk**, not a technical one. **Mitigation:** (a) make the LinkedIn adapter opt-in, default-OFF in Settings, with a plain-language warning about ToS implications on first enable; (b) document the risk in the release notes; (c) consider never shipping the LinkedIn adapter to a broader user base beyond personal use. This is an **open question** flagged for user decision before v1 ships.
- **(R5) Pending-page TTL vs multi-page runs.** The existing 30-minute TTL on pending submits was sized for single-page fills. A long multi-page Workday run could itself take several minutes, and then the user still has the 30-minute window to click Submit. **Mitigation:** TTL starts when the flow registers the pending submit (post-final-step), not when Apply was originally invoked. No change needed, just confirming semantics.
- **(R6) Claude prompt drift.** The classifier's CSS selector output must be valid — a prior sprint fixed a bug where the classifier returned `button:contains("Continue")` (jQuery syntax, not valid CSS). **Mitigation:** classifier prompt includes explicit "CSS selectors only, no `:contains()`" guidance, and the loop validates every returned selector by calling `page.$(selector)` before clicking; invalid selectors immediately error out rather than proceeding blindly.

## 20. Scope for v1

**In scope:**
- Generic multi-page handler (§9) replacing the single-shot `fillForm` call.
- Extended `classify_page` tool (§5) with the new `application_step` kind.
- LinkedIn Easy Apply adapter (§6) — opt-in, default-off pending the ToS decision (§19 R4).
- Workday adapter (§7) — opt-in, default-on.
- `steps_json` schema migration v9 (§14).
- Review-panel per-step carousel (§13).
- Apply-progress secondary-line wizard step display (§10, §15).
- Adapter-disable toggles in Settings (§16).
- Test suite described in §18.

**Explicitly out of scope:**
- Greenhouse / Lever / Ashby-specific adapters. Those ATSs work today via the single-page path; the new loop handles them as 1-step traversals for free.
- iCIMS / Taleo / Brassring / other legacy ATSs.
- LinkedIn "Apply via company website" link-following.
- Background retry / resumable runs beyond the existing cookie-persistence behavior.
- Cover letter generation per step (still deferred from Phase 1b).

## Constraints

- All existing Phase 1b tests MUST keep passing. The `application` classifier kind stays as a first-class case, and single-page applications must produce visually identical Review panels to pre-Phase-5.
- Each adapter MUST be independently disable-able in Settings. Users who prefer to handle LinkedIn manually (e.g., for ToS reasons) can turn off just that adapter.
- The classifier prompt MUST specify "valid CSS selectors only, no jQuery `:contains()` syntax" and the loop MUST validate returned selectors with `page.$()` before acting on them.

## Open questions (for review)

1. **LinkedIn Easy Apply adapter — ship it at all?** The technical work is tractable. The ToS exposure is real. Three options:
   - **(a)** Ship default-ON. Maximum user value. Highest ToS risk.
   - **(b)** Ship default-OFF with a first-run warning modal. User-consent pattern; shifts risk to the user. Recommended.
   - **(c)** Don't ship the LinkedIn adapter in v1. Ship only Workday + generic multi-page. Revisit LinkedIn when there's clearer policy guidance or a LinkedIn-approved integration path (there isn't one today).
2. **Workday per-tenant step-label mapping** — do we hard-code a map of URL path segments to labels (e.g., `My_Experience → "Experience"`), or do we lean entirely on Claude to read the page heading? Hard-coding is faster and more stable but rots as Workday renames paths.
3. **LinkedIn throttle scope** — is "1 per 5 minutes global" too conservative? Too lax? Should it be per-session rather than global? Needs a data-informed decision once we have real-usage telemetry (which we don't today).
4. **Adapter matching when URL is behind a redirect chain** — LinkedIn `linkedin.com/jobs/view/123` sometimes redirects to `linkedin.com/comm/jobs/view/123` or similar after click-through. Matcher needs to handle both, OR we normalize URLs upfront.
