# JobHunt Phase 6: Cover Letters + Interview Prep + Recruiter Outreach Drafting

**Date:** 2026-04-20
**Status:** Draft
**Phase:** 6 (AI authoring assists)
**Depends on:** Phase 1b (apply flow, `tailor-resume`), Phase 1c (server refactor), Phase 2b (profile enrichment), Phase 3a (pipeline tracking)
**Shares schema migration (v9) with:** Phase 5

---

## 1. Overview

Phase 6 is the "AI enhancement" catch-all: a set of Claude-driven authoring assists that run alongside — not in place of — the apply flow. It adds three new surfaces on top of the existing `parse-resume` / `tailor-resume` / `fill-form` / `classify-page` / `verify-submission` toolkit: a **cover-letter drafter** that generates a JD-specific letter during apply prep and can auto-upload it to a matching field, an **interview-prep pack** generator reachable from Job Detail once the pipeline state passes `phone_screen`, and a **recruiter-outreach drafter** that turns a pasted message or LinkedIn URL into a short, specific reply. All three run through the local `claude` CLI via `cli-fallback.ts`, reuse the existing fabrication guard, share a new user-level "writing style" setting, and store their outputs locally next to the job and application records.

---

## 2. Goals

- **Cover letters:** generate a tailored, non-fabricated cover letter during apply prep and auto-insert it into any detected cover-letter field with the user in control of edits.
- **Interview prep:** give the user an on-demand prep pack (likely questions, mapped talking points, questions for the interviewer, technical flashcards) once a job enters the interview stages.
- **Recruiter outreach:** draft short, specific replies to recruiter messages that reference the actual role and the user's real resume bullets — never generic "I'm interested" filler.

---

## 3. Non-goals

- **Real-time interview coaching** (live audio, live speech feedback) — out of scope; would require always-on microphone capture.
- **Mock interview chat** (back-and-forth simulated interviewer) — deferred to potential Phase 7.
- **LinkedIn outreach automation** — we do not send messages on the user's behalf. Same stance as Phase 3b's Gmail posture: drafting yes, sending no.
- **Cover letter A/B testing** — no variant tracking, no "which performed better" dashboards. Users pick a tone; they regenerate if unhappy.
- **Salary negotiation scripts** — a tempting adjacent feature, explicitly deferred.
- **Resume-independent generation** — every drafter requires the user's `base_md` as context. No feature operates from job data alone.

---

## 4. Sub-feature 1: Cover letter drafting

### 4.1 Agent tool

```
draftCoverLetter(session, {
  base_md: string,
  jd_text: string,
  job_title: string,
  job_company: string,
  user_profile: UserProfile,   // name, location, links, preferred tone
}): Promise<{
  letter_md: string,
  tone_notes: string[],   // e.g. "Leaned slightly enthusiastic to match JD energy"
}>
```

Implemented in `server/agent/tools/draft-cover-letter.ts`, registered alongside `tailor-resume` in the agent tool registry.

### 4.2 Generation rules (enforced via system prompt + post-checks)

- **Length:** 200-350 words. Enforced as a hard constraint in the system prompt and validated after generation; if out of range, the tool regenerates once before surfacing to the user.
- **No fabrication.** Reuses the Phase 1b fabrication guard: every concrete claim (company name, technology, metric, dates) must trace back to `base_md` or `user_profile`. Same `checkFabrication()` helper.
- **No overused openers.** Block list: `I am writing to apply`, `I am excited to apply`, `Please accept this letter`, `My name is`, `To whom it may concern`. If the output opens with one of these, regenerate once.
- **Specificity requirement.** The letter must reference (a) at least one specific detail from the JD — product name, stack element, team name, or explicit responsibility — and (b) at least one specific bullet or project from the user's resume. A lightweight post-check does a naive substring scan for JD keywords and resume bullet nouns; if both aren't present, we regenerate once, then fall through and let the user decide.
- **Tone.** Controlled by the user's `writing_style` setting (§7): `neutral` (default), `enthusiastic`, or `concise`. Tone is passed into the prompt as an explicit modifier.
- **No em dashes of praise for the company** (e.g. "a truly remarkable company"). The prompt explicitly forbids sycophantic adjectives.

### 4.3 Storage

New column on `applications` (v9 migration):

```sql
ALTER TABLE applications ADD COLUMN cover_letter_md TEXT NULL;
ALTER TABLE applications ADD COLUMN cover_letter_tone TEXT NULL;   -- the tone used
ALTER TABLE applications ADD COLUMN cover_letter_used BOOLEAN NOT NULL DEFAULT 0;
```

The letter lives with the application, not the job: two applications to the same job (e.g. re-applying after a rejection) can have different letters.

### 4.4 UI — Review panel

The existing Review panel (shown after `tailor-resume` + `fill-form` prep) gets a new **Cover letter** card directly above the tailored resume card.

Card contents:

- Heading: **Cover letter**
- Subheading: tone chip (`neutral` / `enthusiastic` / `concise`) + regenerate-with-different-tone dropdown.
- Body: Markdown editor with live preview (same component family as the tailored-resume editor — we already use a split-pane MD editor there).
- Action row: **Copy to clipboard**, **Download as PDF** (reuses the existing MD→PDF pipeline), **Regenerate**, **Discard**.
- Status toggle: **Used / Not used** — flips `cover_letter_used`. Defaults to `Not used` until the user clicks send or copy-to-clipboard, at which point it auto-flips to `Used`. User can override manually.

### 4.5 File-field auto-upload

`fillForm` already classifies form fields by label. Phase 6 adds two new detected field types:

- `cover_letter_textarea` — a `<textarea>` whose label matches `/cover letter|cover note|motivation letter/i`. The generated `letter_md` is rendered to plain text (strip MD) and inserted.
- `cover_letter_file` — a file-upload input whose label or adjacent text matches the same pattern. The letter is rendered to PDF via the existing MD→PDF pipeline, written to a temp path, and uploaded.

If both are present (rare), textarea wins — it's more likely the primary field.

If neither is present, the letter stays in the Review panel for manual copy-paste; nothing else changes.

---

## 5. Sub-feature 2: Interview prep

### 5.1 Agent tool

```
prepForInterview(session, {
  base_md: string,
  jd_text: string,
  job_title: string,
  job_company: string,
  round_type?: 'behavioral' | 'technical' | 'onsite',   // default 'behavioral'
}): Promise<PrepPack>

type PrepPack = {
  pack_md: string,          // the full renderable markdown
  questions: Array<{
    question: string,
    kind: 'behavioral' | 'technical' | 'role-specific',
    talking_points: string[],      // 3-5 points, pulled from base_md
    source_bullets: string[],      // references to resume bullets
  }>,
  questions_for_interviewer: string[],   // 3 items
  flashcards: Array<{ concept: string, note: string }>,  // 5 items, only for technical rounds
}
```

Implemented in `server/agent/tools/prep-for-interview.ts`.

### 5.2 Contents of a prep pack

- **8 likely questions.** Mix depends on `round_type`:
  - `behavioral`: 6 behavioral + 2 role-specific.
  - `technical`: 2 behavioral + 4 technical + 2 role-specific.
  - `onsite`: 4 behavioral + 2 technical + 2 role-specific.
- **Talking points per question.** 3-5 bullets pulled from the user's resume, rephrased into interview-speak. Each talking point references the source bullet so the user can trace it back.
- **3 questions for the interviewer.** Good ones — not "what's the culture like?" The prompt explicitly asks for questions grounded in the JD (e.g., asking about a specific process or tool the JD mentions).
- **5 flashcards** (technical rounds only). Concept → one-sentence note. Sourced from the JD's technical requirements intersected with the user's resume.

### 5.3 Fabrication posture

Interview prep is **less strict** than the cover letter. Talking points are allowed to rephrase and synthesize resume bullets; however, the guard still runs and flags any invented:

- Company names not in `base_md` or `user_profile`.
- Technologies not in `base_md` or in the JD.
- Specific dates or metrics not in `base_md`.

Flagged items render in the UI with a warning chip and a one-click "trace source" that shows which resume line the guard failed to match against.

### 5.4 UI

- **"Prep for interview" button on Job Detail.** Visible when `pipeline_state` is `phone_screen` or later (integrates with Phase 3a's pipeline enum). Disabled with tooltip when earlier.
- **Dedicated Prep page.** Route: `/jobs/:id/prep/:prepId`. Shows the generated pack as a readable document with collapsible question cards.
- **Round-type switcher.** Top of the page: toggle between behavioral / technical / onsite. Switching triggers a new `prepForInterview` call with the new `round_type`; each round type gets its own stored row (see §5.5).
- **Print-to-PDF.** Button uses the existing MD→PDF pipeline for offline prep (taking notes on paper, opening on a tablet, etc.).
- **Regenerate.** Per round type; replaces the current row.

### 5.5 Storage

```sql
CREATE TABLE job_interview_preps (
  id INTEGER PRIMARY KEY,
  job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  round_type TEXT NOT NULL CHECK (round_type IN ('behavioral','technical','onsite')),
  pack_md TEXT NOT NULL,
  pack_json TEXT NOT NULL,        -- the structured PrepPack, for re-rendering
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_prep_job ON job_interview_preps(job_id);
```

A user can have multiple preps per job — one per round type (unique per `(job_id, round_type)` is **not** enforced; regenerating just inserts a new row and the UI shows the most recent by default, with a history drawer).

---

## 6. Sub-feature 3: Recruiter outreach drafting

### 6.1 Agent tool

```
draftRecruiterReply(session, {
  message_text_or_url: string,    // raw message OR a LinkedIn URL
  base_md: string,
  target_job?: { title: string, company: string, jd_text?: string },
  user_profile: UserProfile,
  goal: 'initial_reply' | 'follow_up' | 'thank_you',
}): Promise<{
  message_md: string,
  tone_notes: string[],
  parsed_context?: {
    recruiter_name?: string,
    recruiter_company?: string,
    mentioned_role?: string,
    source: 'raw_text' | 'linkedin_fetch',
  },
}>
```

Implemented in `server/agent/tools/draft-recruiter-reply.ts`.

### 6.2 Input handling

- **Raw text input** (default path): user pastes the incoming message. Fastest, most reliable.
- **LinkedIn URL path**: if `message_text_or_url` looks like a LinkedIn message or profile URL, the tool uses the existing Playwright runner (same browser infra as `fill-form`) to fetch the surrounding message thread, extract the latest inbound message, and pass it through. If LinkedIn fetch fails (auth expired, rate-limited, DOM change), the tool returns an error with `fallback: 'paste_raw_text'` and the UI prompts the user to paste.
- Either path produces `parsed_context` so the UI can show "we detected recruiter name: **Jamie Chen**, company: **Acme**" and let the user correct before generation.

### 6.3 Generation rules

- **Length:** 80-200 words.
- **Reference the recruiter by name** if available.
- **Reference the specific job or company** the recruiter mentioned, or the `target_job` if provided.
- **No filler.** Block-list openers like "I hope this message finds you well".
- **Tone** from user's `writing_style` setting.
- **Always include a clear next-step question.** Examples: "Could we set up a 20-minute call this week?", "Happy to share my resume — would you like me to send a tailored version for the role?", "Is there a best time to connect next week?". The prompt enforces that the last sentence is a question.
- **Goal-specific tuning:**
  - `initial_reply`: warm, curious, asks for the JD if not already provided.
  - `follow_up`: references a prior touchpoint, restates fit succinctly, proposes a specific next step.
  - `thank_you`: post-interview; short, references one specific topic from the conversation if the user supplies it, reiterates interest, asks about timeline.

### 6.4 Fabrication guard

Same guard as cover letters; anything invented (wrong company name, invented mutual connection, fabricated "I've been following your work on X") gets flagged before the draft is shown.

### 6.5 UI

**New top-level nav entry: Outreach.** (Tab, not a modal — recruiter drafts are frequent enough that burying them in a modal creates friction.)

The Outreach page has three sections:

1. **Draft a reply.** Form with:
   - Paste-incoming-message textarea (or a LinkedIn URL).
   - Goal radio: initial reply / follow-up / thank-you.
   - Target job dropdown: populated from the user's jobs (ordered by most-recent `pipeline_state` change). Optional — user can draft without a job.
   - Parsed context preview (read-only, editable if user wants to correct the name/company).
   - Generate button.
2. **Output.** Markdown preview of the generated message with Copy to clipboard, Regenerate, and tone switcher.
3. **Saved drafts.** Per-recruiter or per-job history. Schema:

```sql
CREATE TABLE recruiter_outreach_drafts (
  id INTEGER PRIMARY KEY,
  job_id INTEGER NULL REFERENCES jobs(id) ON DELETE SET NULL,
  recruiter_name TEXT NULL,
  recruiter_company TEXT NULL,
  goal TEXT NOT NULL,
  inbound_message TEXT NULL,
  draft_md TEXT NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  used BOOLEAN NOT NULL DEFAULT 0
);
```

---

## 7. Shared: tone and style settings

New Settings section: **Writing style**.

- Single enum: `neutral` (default), `enthusiastic`, `concise`.
- Persisted on `users`:

```sql
ALTER TABLE users ADD COLUMN writing_style TEXT NOT NULL DEFAULT 'neutral'
  CHECK (writing_style IN ('neutral','enthusiastic','concise'));
```

- Applied to all three drafters via the system prompt (tone is baked in as a literal string the prompt references).
- Per-generation override: the Review-panel cover letter card and the Outreach output both expose a tone chip that overrides the user default for that one generation, without mutating the setting.

`enthusiastic` and `concise` are not radically different from `neutral` — they're adjustments, not personality transplants. The prompt describes them as: `enthusiastic` = one extra sentence of specific interest, warmer verbs; `concise` = shave filler, drop the closing pleasantry, keep it under 60% of neutral length.

---

## 8. Claude integration

All three tools use the existing `server/agent/cli-fallback.ts` helper that spawns `claude -p` with the session-scoped prompt. They share a common **system-prompt prefix** defined in `server/agent/prompts/shared-drafter-prefix.ts`:

> You are a writing assistant inside JobHunt. Every factual claim you make (company, technology, metric, date, project) must come from the provided `base_md` (the user's resume) or `user_profile`. If a fact is not in those inputs, you must not include it. You are writing in the user's preferred tone: `{tone}`. Keep outputs within the stated length bounds. Never use filler openers. Never invent specifics to sound impressive.

Each tool then appends its own task-specific body (cover letter rules, prep-pack rules, outreach rules).

No streaming — each tool returns a single JSON payload the agent parses. Errors from the CLI (timeout, malformed JSON, length violation) trigger one automatic retry, then surface to the UI with the raw Claude output in a diagnostics drawer.

---

## 9. Fabrication safeguards

Reuses the Phase 1b `checkFabrication(base_md, extras_md, output) -> FabricationReport` helper, called after each generation.

- **Cover letters** (strict): any flagged fabrication blocks the output from reaching the Review panel auto-upload; user sees the draft with flags inline and must clear or override them before the "insert into form" path is armed.
- **Outreach** (strict): same posture — user must review flags before sending.
- **Interview prep** (lenient): talking points may rephrase bullets freely. The guard only hard-flags invented companies, invented technologies, and invented dates/metrics. Flagged items render as a yellow chip on the question card with a "trace source" affordance.

The guard itself isn't new in Phase 6 — it's the same function `tailor-resume` uses. The only change is wiring: three new call sites.

---

## 10. Schema (v9 migration — shared with Phase 5)

```sql
-- Phase 6 additions, on top of Phase 5's shared v9 file.

ALTER TABLE applications ADD COLUMN cover_letter_md TEXT NULL;
ALTER TABLE applications ADD COLUMN cover_letter_tone TEXT NULL;
ALTER TABLE applications ADD COLUMN cover_letter_used BOOLEAN NOT NULL DEFAULT 0;

ALTER TABLE users ADD COLUMN writing_style TEXT NOT NULL DEFAULT 'neutral'
  CHECK (writing_style IN ('neutral','enthusiastic','concise'));

CREATE TABLE job_interview_preps (
  id INTEGER PRIMARY KEY,
  job_id INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  round_type TEXT NOT NULL CHECK (round_type IN ('behavioral','technical','onsite')),
  pack_md TEXT NOT NULL,
  pack_json TEXT NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_prep_job ON job_interview_preps(job_id);

CREATE TABLE recruiter_outreach_drafts (
  id INTEGER PRIMARY KEY,
  job_id INTEGER NULL REFERENCES jobs(id) ON DELETE SET NULL,
  recruiter_name TEXT NULL,
  recruiter_company TEXT NULL,
  goal TEXT NOT NULL CHECK (goal IN ('initial_reply','follow_up','thank_you')),
  inbound_message TEXT NULL,
  draft_md TEXT NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  used BOOLEAN NOT NULL DEFAULT 0
);
CREATE INDEX idx_outreach_job ON recruiter_outreach_drafts(job_id);
```

All columns and tables are local-only; no server-side storage.

---

## 11. Apply flow integration

The existing apply flow (Phase 1b) orchestrates: `tailor-resume` → `fill-form` prep → Review panel → user clicks apply → Playwright submits → `verify-submission`.

Phase 6 inserts **cover letter drafting** as a parallel step to `tailor-resume`:

```
apply(job):
  parallel:
    tailored_resume = tailor-resume(base_md, jd_text, ...)
    cover_letter    = draftCoverLetter(base_md, jd_text, ...)
  form_plan = fill-form(tailored_resume, cover_letter, ...)   # receives both
  present Review panel (resume + cover letter cards)
  user edits, then clicks apply
  Playwright submits; fill-form uses cover_letter_md for any cover-letter field
  verify-submission
```

By the time the user sees the Review panel, the letter is ready. If Claude is slow, the resume card renders first and the cover letter card shows a loading shimmer; the user can still edit the resume while the letter is generating.

**Interview prep** is fully on-demand, triggered by the Job Detail button. No hook into the apply flow.

**Recruiter outreach** is fully user-initiated from the Outreach tab. No hook into the apply flow.

---

## 12. UI details

### Cover letter card (Review panel)
- Regenerate with a different tone (inline dropdown, no modal).
- Mark as Used / Not used toggle (fuels post-v1 analytics — "which tone correlates with interview rate?").
- Download as PDF (MD→PDF pipeline, same as resume PDF).
- Inline fabrication-flag chips on any flagged sentence, with a "trace source" popover.

### Prep page
- Collapsible question cards; clicking a question expands talking points + source bullets.
- Print-to-PDF button at the top; renders the full pack including flashcards.
- Round-type switcher at the top.
- History drawer on the right showing prior preps for this job (with timestamps).

### Outreach tab
- Saved drafts list filterable by job or by recruiter name.
- Each saved draft has a **Used** toggle the user flips after they send.
- Clicking a saved draft loads it back into the editor for quick follow-up generation (pre-filling the "target job" and "parsed context").

---

## 13. Testing

### Unit tests

- `draftCoverLetter`: FakeAgentSession with fixture responses. Cases: length enforcement, overused-opener block, specificity check (JD keyword present, resume bullet referenced), tone variants.
- `prepForInterview`: FakeAgentSession. Cases: correct question mix per `round_type`, talking-point source tracing, flashcards only on technical.
- `draftRecruiterReply`: FakeAgentSession. Cases: last-sentence-is-a-question enforcement, recruiter-name substitution, goal variants, LinkedIn-fetch failure fallback.
- Fabrication guard: strict-mode cases on cover letter and outreach (invented company name → blocked); lenient-mode cases on prep pack (rephrased bullet → allowed, invented tech → flagged).

### Integration tests

- **Apply flow with cover letter field present.** Fixture: a Workday-like form with a "Cover letter" textarea. Assert the generated letter is inserted, stripped of MD, into the textarea before submit.
- **Apply flow with cover letter file-upload field.** Fixture: a Greenhouse-like form. Assert a PDF is rendered and attached.
- **Apply flow with no cover letter field.** Assert the letter stays in the Review panel; no form manipulation attempted.
- **Interview prep button gating.** Assert the button is disabled at pipeline states earlier than `phone_screen`, enabled from `phone_screen` onward.
- **Outreach LinkedIn fallback.** Stub a LinkedIn fetch failure; assert the UI prompts the user to paste raw text and the tool re-runs successfully on the pasted text.

### Manual QA checklist

- Generate three cover letters at three tones for the same job; confirm they differ meaningfully.
- Generate three prep packs (one per round type); confirm question mix shifts.
- Paste a real recruiter message (anonymized) and confirm the draft references the right name and role.

---

## 14. Risks

- **Hallucinated cover letter facts.** Mitigation: fabrication guard + strict posture + user review before the upload-to-form path is armed. We accept that a determined user can override flags; the goal is to catch accidents, not enforce.
- **Generic-sounding output.** Mitigation: specificity check post-generation (JD keyword + resume bullet reference). If still generic, the user regenerates. We explicitly do **not** try to auto-select the best of N generations — that trades determinism for latency.
- **LinkedIn message parsing fragility.** The DOM is unstable. Mitigation: paste-raw-text is always the first-class path; URL-fetch is a convenience, not a dependency. Any fetch failure transparently falls back.
- **Prep packs reveal patterns the user hasn't earned.** A user who practices from predicted questions may be over-prepared for irrelevant territory. Mitigation: every prep page opens with an explicit disclaimer — *"These are predicted questions based on the JD and your resume, not guaranteed interview content."* We do not imply insider knowledge.
- **User treats drafts as final.** The Used toggle defaults to Not used; we never auto-submit outreach. Copy-to-clipboard is always a conscious action.
- **Cross-phase schema coupling.** Phase 5 and Phase 6 share the v9 migration. Mitigation: the migration file lives in one place; both phases are landing within the same quarter and coordinating on a single SQL file is lower-risk than two back-to-back v9/v10 migrations against the same tables.

---

## 15. Scope for v1

**In v1:**
- Cover letter drafting with auto-upload into detected textarea and file-upload fields.
- Writing-style setting (neutral / enthusiastic / concise).
- Fabrication guard on cover letters (strict).
- Interview prep as a manual, on-demand button from Job Detail with round-type switcher and print-to-PDF.
- Schema migration v9 (cover-letter columns, writing_style, job_interview_preps, recruiter_outreach_drafts) landed together with Phase 5.

**Deferred to v1.5:**
- Recruiter outreach drafting. Reason: the LinkedIn-fetch path is the most fragile piece of Phase 6 and we want the cover-letter + prep surfaces stable before introducing a third entry point. The `recruiter_outreach_drafts` table still ships in v9 so v1.5 is purely additive on the UI side.

**Deferred further (Phase 7 or later):**
- Mock interview chat (back-and-forth simulated interviewer).
- Real-time interview coaching.
- Outreach sent-on-behalf automation (explicit non-goal).
- Cover letter A/B analytics.
- Salary negotiation scripts.
