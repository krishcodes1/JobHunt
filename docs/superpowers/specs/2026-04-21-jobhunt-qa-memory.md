# JobHunt — Q&A Memory for Novel Application Questions

- **Date:** 2026-04-21
- **Status:** Draft (design proposal)
- **Builds on:** [Phase 1b auto-apply](2026-04-19-jobhunt-phase-1b-auto-apply.md)

---

## 1. Overview

Phase 1b's fill-form pipeline answers standard application questions from the user's profile (contact, work authorization, demographics, compensation, availability, etc.) and surfaces anything it cannot answer in the Review panel for manual entry. This works, but every novel question is asked again on the next site even when the answer is identical. A user who answered "Have you ever been discharged by an employer?" with "No" on a PLS application has to answer it again on the next retail application, and the next, forever.

Q&A Memory fixes this. When the user answers an unfilled field in the Review panel (or edits a value directly in the browser), the system captures the question/answer pair to a local SQLite table. On subsequent applications, the fill-form pipeline loads prior answers and applies them — via exact hash match for repeat questions, and via Claude-assisted semantic match for paraphrases. Over time, the set of "questions the user must answer manually" shrinks to zero for any form they encounter repeatedly.

## 2. Goals

1. **First-time manual, every time after automatic.** A novel question the user answers once on site A should autofill on every other site that poses the same (or near-identical) question.
2. **Zero network egress.** All Q&A data stays in local SQLite. Continues JobHunt's data-ownership posture — no cloud sync, no third-party APIs. Claude calls already go through the user's OAuth Max session.
3. **No duplicate profile coverage.** Profile categories (Category 1–11 in `fill-form.ts`) still take precedence. Q&A Memory covers only what the profile does not.
4. **Two capture channels.** Users who fill via the Review panel AND users who type directly in the browser before submitting both have their answers captured.

## 3. Non-goals

- **Cloud sync / cross-device transfer.** Local-only. Users who want to move memory between machines copy the SQLite file manually.
- **Embedding-based semantic matching.** Normalized-hash + Claude-prompt fallback is sufficient. A separate embedding model adds latency, dependency weight, and marginal quality.
- **Per-company / per-role answer variants.** Schema reserves a `company_domain` column but v1 uses global latest-wins. Context-sensitive answers (e.g., salary expectation per employer) are deferred to v2 pending real data.
- **Auto-submit on second application.** Submit still requires user confirmation. Q&A Memory removes fill-time friction, not review-time friction.
- **Promote-to-profile UX.** If a user answers the same custom question three times, v1 does not prompt "add this to your profile?" Deferred.

## 4. The problem — grounded in a real PLS run

A recent attempt to apply via PLS Careers flagged 16 required fields (8 unique, reported twice by the site). They split into three causes:

**Category A — profile has the field but the value is blank:**
- Location (City), work authorization, 18+, currently employed

**Category B — profile has no slot at all:**
- "Prohibited by a regulatory agency from working in financial services?"
- "Discharged by an employer?"
- "Worked for PLS before?"

**Category C — terms-acceptance not handled:**
- "Applicant's Statement ... I Accept" (long legal checkbox)

Q&A Memory is specifically the fix for **Category B**. Category A is addressed by a separate profile-completeness gate (out of scope here). Category C is addressed by a one-line prompt rule addition (also out of scope here).

## 5. Data model

One new SQLite table:

```sql
CREATE TABLE qa_memory (
  id INTEGER PRIMARY KEY,
  question_hash TEXT NOT NULL,
  question_text TEXT NOT NULL,
  field_type TEXT NOT NULL,
  answer_text TEXT NOT NULL,
  decision TEXT NOT NULL DEFAULT 'answer',
  company_domain TEXT,
  first_seen_at TEXT NOT NULL,
  last_used_at TEXT,
  use_count INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_qa_memory_hash ON qa_memory(question_hash);
CREATE INDEX idx_qa_memory_last_used ON qa_memory(last_used_at DESC);
```

**Columns:**
- `question_hash` — sha256 of the normalized label (§6). Primary lookup key for exact match.
- `question_text` — raw label as surfaced by `scan-page-fields.ts`. Used for Settings display and for the `<PRIOR_ANSWERS>` payload Claude sees.
- `field_type` — one of `text | email | tel | url | textarea | select | combobox | radio | checkbox | phone_intl`. Propagated so the fill dispatcher uses the right widget interaction.
- `answer_text` — the value to apply. For `select / combobox / radio`, the exact option text.
- `decision` — `'answer'` means apply `answer_text`; `'decline'` means the user chose never to answer this question. v1 always writes `'answer'`; the column is reserved for a future "decline permanently" toggle.
- `company_domain` — reserved. Always `null` in v1.
- `first_seen_at`, `last_used_at`, `use_count` — bookkeeping for recency-based load and future eviction.

**Collision rule (v1):** latest-wins, globally. Upsert keyed on `question_hash` overwrites `answer_text` and refreshes `last_used_at`.

**Never cached:**
- Fields the fill-form prompt maps to a profile category (Claude returns them with a profile-sourced value — we don't capture those back).
- Cover-letter textareas (matched by `isCoverLetterField` in [fill-form.ts](../../apps/main/src/agent/tools/fill-form.ts)).
- Fields Claude skipped with reason `open_ended` (job-specific prose — different per posting).
- Fields Claude skipped with reason `sensitive` (EEO / demographic — intentionally never stored).
- File uploads.

## 6. Normalization and hashing

```ts
export function normalizeQuestion(label: string): string {
  return label
    .toLowerCase()
    .normalize('NFKD')                       // curly quotes → straight, etc.
    .replace(/[\p{P}\p{S}]/gu, ' ')          // strip punctuation + symbols (Unicode-aware)
    .replace(/\s+/g, ' ')                    // collapse whitespace
    .trim();
}

export function hashQuestion(label: string): string {
  return createHash('sha256')
    .update(normalizeQuestion(label))
    .digest('hex');
}
```

**What normalizes to a match:**
- `"Are you 18+?"` → `"are you 18"` ↔ `"ARE YOU 18+ ???"` → `"are you 18"` ✓
- `"Have you worked for PLS before?"` → `"have you worked for pls before"` ↔ the same wording with extra whitespace ✓

**What does NOT match** (falls through to Claude semantic fallback):
- `"Are you 18+?"` vs `"Are you 18 years of age or older?"` — different wording
- `"Are you 18 or older?"` vs `"Are you over 18?"` — different wording

Normalization is intentionally conservative. False positives (treating different questions as the same) are strictly worse than false negatives — a false positive autofills a wrong answer and the user has to debug it; a false negative simply asks Claude to fuzzy-match, which it does well.

## 7. Capture flow

### 7.1 Review-panel capture (X)

The Review panel already shows each unfilled field as a labeled, editable row.

1. Add a **"Remember this answer"** checkbox to each unfilled row, default **ON**. Tooltip: *"Your answer is saved locally for future applications."*
2. When the user commits the row's value (existing "Use this answer" action), the renderer IPC's `saveQaMemory({ label, fieldType, value, rememberAnswer })`.
3. `ipc.ts` forwards to `qa-memory.ts`, which computes the hash and upserts.
4. The Review panel persists the value in-session so the next submit carries the new answer regardless of IPC round-trip.

The "Remember" checkbox state is per-row, per-session — only. A user who unchecks for a sensitive one-off answer gets that choice respected for the current application, but the next application defaults back to ON. No persistent "always hide Remember" flag in v1; users who want that can disable the entire feature via the Settings tab (future toggle) or Delete-all after the fact.

### 7.2 Submit-time DOM diff (Y)

Right before `submit-application.ts` calls `page.click(submitSelector)`, run:

```ts
async function captureDomDiff(page: Page, filledFromClaude: FilledField[]): Promise<void> {
  const currentFields = await scanPageFields(page, { errorsOnly: false });
  for (const field of currentFields) {
    if (field.type === 'file') continue;
    if (isCoverLetterField(field)) continue;
    const currentValue = await readFieldValue(page, field);
    if (!currentValue || !currentValue.trim()) continue;
    const fromClaude = filledFromClaude.find(f => f.selector === field.selector);
    if (fromClaude?.value === currentValue) continue;  // unchanged
    await qaMemory.upsert({
      question_hash: hashQuestion(field.label),
      question_text: field.label,
      field_type: field.type,
      answer_text: currentValue,
    });
  }
}
```

`readFieldValue(page, field)` dispatches per widget (mirror of the fill-side dispatcher):

- `text | email | tel | url | textarea`: `page.inputValue(selector)`
- `select`: read `.value`, resolve to the `<option>`'s label text
- `combobox`: read the text of `[aria-selected="true"]` or the opener's visible child
- `radio`: find the checked member in the group, resolve to its label text
- `checkbox`: read `.checked` boolean, store `'yes'` / `'no'`
- `phone_intl`: read the tel input value (country picker state is ignored in v1)

Per-field capture is best-effort — individual failures log and skip; submit continues. No exception from capture aborts the submit.

## 8. Match flow (hybrid C)

In `fillForm()`, before assembling the Claude prompt:

```ts
const memory = await qaMemory.listRecent(200);
const memoryByHash = new Map(memory.map(m => [m.question_hash, m]));

const directHits: Array<{ field: PageField; value: string }> = [];
const remainingFields: PageField[] = [];

for (const field of fields) {
  const hit = memoryByHash.get(hashQuestion(field.label));
  if (hit && hit.field_type === field.type && isAnswerStillValid(field, hit.answer_text)) {
    directHits.push({ field, value: hit.answer_text });
  } else {
    remainingFields.push(field);
  }
}
```

**`isAnswerStillValid`** — for `select / combobox / radio`, verifies `answer_text` is in `field.options`. For other field types, always true. This guards against stale answers when a form renames its options.

**Direct hits** are applied via the existing `fillField(page, field, value)` dispatcher. No Claude call.

**Remaining fields** go to Claude with a new prompt section inserted between `<PROFILE>` and `<FORM_FIELDS>`:

```
<PRIOR_ANSWERS>
[
  { "question": "Have you worked for PLS before?", "type": "radio", "answer": "No" },
  { "question": "Have you ever been discharged by an employer?", "type": "radio", "answer": "No" }
]
</PRIOR_ANSWERS>
```

Capped at top **N = 50** rows by `last_used_at DESC` to bound prompt tokens. Entries beyond 50 remain available for exact-hash hits; only the top 50 participate in Claude's fuzzy match.

A new section added to [`buildSystemPrompt`](../../apps/main/src/agent/tools/fill-form.ts):

```
=================================================================
PRIOR ANSWERS — questions the candidate has answered before
=================================================================
The PRIOR_ANSWERS block lists questions the candidate previously answered
on other applications. For each FORM_FIELDS entry:

- If its label exactly or semantically matches a PRIOR_ANSWERS question,
  USE that answer. Common paraphrases count as a match (e.g.,
  "Are you 18+?" ≡ "Are you 18 years of age or older?").
- Profile categories (§1-12 above) STILL take precedence. Only use
  PRIOR_ANSWERS for questions no profile category covers.
- If a PRIOR_ANSWER's `answer` is not in the field's `options` list
  (select / combobox / radio), do NOT use it — it's stale. Fall through.
- Do NOT fabricate a match. If nothing matches, apply normal rules or
  skip with a reason.
```

Claude's response includes memory-sourced fills in its `fills` array as always. The fill-form orchestrator treats memory-sourced fills and profile-sourced fills identically at apply time.

## 9. Integration with existing fill-form

The smallest change surface:

```ts
// fill-form.ts — added to fillForm()
const memory = await qaMemory.listRecent(200);
const { directHits, remainingFields, priorAnswersForPrompt } =
  partitionByMemory(fields, memory);

// Apply direct hits first — no Claude round-trip
for (const { field, value } of directHits) {
  try {
    await fillField(input.browserPage, field, value);
    filled.push({ label: field.label, value, selector: field.selector });
    await qaMemory.recordUse(hashQuestion(field.label));
  } catch (err: any) {
    unfilled.push({
      label: field.label,
      selector: field.selector,
      reason: `memory_fill_failed: ${err?.message ?? String(err)}`,
    });
  }
}

// Claude sees only the remaining fields + prior answers
const prompt = buildFillFormPrompt(
  user, jobTitle, jobCompany, jdText, resumeMd,
  remainingFields, todayIsoDate(), priorAnswersForPrompt,
);
```

`buildFillFormPrompt` gains an optional `priorAnswers: PriorAnswer[]` argument. When present, inserts the `<PRIOR_ANSWERS>` section and the matching rule block. When absent/empty, the prompt is byte-identical to today's — preserving all existing tests.

## 10. Review panel changes

- Unfilled rows gain a right-side **"Remember this answer"** checkbox, default **ON**.
- Tooltip: *"Your answer is saved locally for future applications."*
- On row-commit, the renderer's IPC payload includes `rememberAnswer: boolean`.
- No change to filled rows — they are already answered, already wouldn't re-ask.

## 11. Settings — "Saved answers" tab (v1 minimal)

A new Settings tab listing stored memory:

| Column | Content |
|---|---|
| Question | `question_text` (truncated to 80 chars, full on hover) |
| Type | `field_type` |
| Answer | `answer_text` |
| Last used | relative timestamp ("2 days ago") |
| Uses | `use_count` |
| Actions | **Delete** per row |

Footer: **"Delete all saved answers"** (with confirmation modal).

**Deferred to v2:**
- Inline editing (v1: user Deletes and answers again on next form)
- Filter / search
- Export / import

## 12. Schema migration (v10)

`schema.ts` — add the `qa_memory` table definition.
`migrate.ts` — add v10 migration running `CREATE TABLE qa_memory ...` + `CREATE INDEX ...`.

Safe upgrade: no existing data touched, no columns modified elsewhere. Rollback is `DROP TABLE qa_memory` — destructive; users lose memory. No pre-v1 semver guarantee.

## 13. Files

**New:**
- `apps/main/src/db/repositories/qa-memory.ts` — `upsert(row)`, `listRecent(limit)`, `recordUse(hash)`, `deleteByHash(hash)`, `deleteAll()`
- `apps/main/src/flows/qa-memory-normalize.ts` — `normalizeQuestion(label)`, `hashQuestion(label)`; lives next to `scan-page-fields.ts`, shared by fill-side and capture-side
- `apps/renderer/src/pages/Settings.tsx` — new page; routed from App.tsx; "Saved answers" tab
- Tests: `qa-memory.test.ts`, `qa-memory-normalize.test.ts`, `fill-form-with-memory.test.ts`, `submit-application-capture.test.ts`

**Edited:**
- `apps/main/src/db/schema.ts` — `qa_memory` table
- `apps/main/src/db/migrate.ts` — v10
- `apps/main/src/agent/tools/fill-form.ts` — partition by memory, inject `<PRIOR_ANSWERS>`, apply direct hits
- `apps/main/src/flows/submit-application.ts` — pre-submit DOM diff + capture
- `apps/main/src/ipc.ts` — `saveQaMemory`, `listQaMemory`, `deleteQaMemory`, `deleteAllQaMemory`
- `apps/renderer/src/components/ReviewPanel.tsx` — per-row "Remember this answer" checkbox
- `apps/renderer/src/ipc.ts` — renderer-side IPC wrappers for the four new endpoints
- `apps/renderer/src/App.tsx` — add Settings route

## 14. Failure modes

| Symptom | Cause | Handling |
|---|---|---|
| Stale answer — option no longer exists | Form renamed / removed an option | `isAnswerStillValid` rejects the direct hit; prompt rule §8 tells Claude to reject if `answer` not in `options`. Falls through to profile/Claude matching. |
| Hash collision across truly different questions | Over-aggressive normalization | sha256 + current normalize function rules this out. Monitor in §15 tests. |
| Sensitive value stored unintentionally | User typed a sensitive answer with Remember=ON | Settings tab lets user Delete. v2: pre-row decline checkbox. |
| Memory table grows unbounded | 500+ applications over time | `listRecent(200)` caps load cost; raw table can grow but reads stay flat. Explicit eviction deferred. |
| Direct-hit fill fails (selector stale) | Page restructured between scan and fill | Per-field try/catch (§9). Logs, marks field as unfilled with `memory_fill_failed`. Claude sees it on retry. |
| DOM diff captures an empty-string value | User cleared a Claude-filled field | `captureDomDiff` skips if `!currentValue.trim()`. |
| DOM diff captures an EEO/demographic answer | User typed a sensitive answer manually | Capture skip list (§5) filters out fields that were in Claude's `skip` list with reason `sensitive`. |

## 15. Testing

**Unit:**
- `normalizeQuestion` stable across case, whitespace, punctuation, unicode variants.
- `hashQuestion` deterministic — same normalized input → same hash.
- `qa-memory.ts`: upsert is idempotent on hash collision; `recordUse` increments and updates timestamp; `listRecent(N)` returns correct order.
- `partitionByMemory`: given fields + memory, correct split into direct hits + remaining, including `field_type`-mismatch rejection and stale-option rejection.

**Integration:**
- Seed 3 rows in `qa_memory`. Run `fillForm` against an HTML fixture containing matching + non-matching fields. Assert:
  - Hash-matching fields are filled without a Claude invocation (mock agent, assert zero calls for those fields).
  - Non-matching fields go to Claude with a `<PRIOR_ANSWERS>` section present.
  - Claude's mocked fills are applied correctly.
- DOM-diff capture: Playwright page with pre-filled Claude values; simulate user editing a radio; `captureDomDiff` upserts a new row; re-run fill → direct hit, zero Claude calls.

**Manual smoke:**
- Apply to a real PLS posting. Answer the 3 Category B questions manually. Submit.
- Re-open the same PLS posting. Run Apply → Review panel shows 0 unfilled Category B Qs.
- Apply to a different retail form with the same "discharged?" question, slightly paraphrased → Claude fuzzy-match hits, Q is pre-filled.

## 16. Scope — v1 (in / out)

**In:**
- `qa_memory` table + repo
- Normalization + hashing helpers
- fill-form memory partition + `<PRIOR_ANSWERS>` prompt section
- Submit-time DOM-diff capture
- Review panel "Remember" checkbox (default ON)
- Settings "Saved answers" list with Delete + Delete-all
- Test suite (§15)

**Out (deferred):**
- Inline edit in Settings (Delete + re-answer in v1)
- Per-company answer scoping (column exists, logic deferred)
- Embedding-based matching
- Promote-to-profile UX when answered ≥3×
- Cloud sync
- "Decline permanently" checkbox

## 17. Constraints

- All existing Phase 1b tests MUST keep passing. The fill loop must work with an empty `qa_memory` table (first ever run, no regressions).
- No new network egress. Q&A Memory is local-only.
- `<PRIOR_ANSWERS>` payload MUST cap at 50 entries to keep room under the Claude Max rolling-window budget.
- `normalizeQuestion` MUST NOT change without a migration plan — changing it invalidates every stored hash. Document this with a `@stability: locked` comment in `qa-memory-normalize.ts`.
- `isAnswerStillValid` MUST be applied on the direct-hit path AND taught to Claude via the prompt rule. Both layers check independently.

## 18. Open questions

1. **Does the `<PRIOR_ANSWERS>` section push us over context budget** on large forms (Workday 50+ fields)? If so, prune by type — e.g., include only `radio`-type prior answers when most remaining fields are radios. Defer pending real measurements.
2. **Direct-hash hits across field types** — if the user answered a question as `text` on one site (free text "Yes") but the current site renders it as `radio` with options `["Yes", "No"]`, should we attempt a cross-type match? v1: `field_type` must match. Reconsider once we have capture data.
3. **"Decline permanently"** — column exists (`decision = 'decline'`), no UI surfaces it. Do we need it for v1, or does Delete-after-the-fact suffice? Lean toward Delete-sufficient for v1.

---

## Constraints recap

- Preserve Phase 1b test parity.
- Local-only data.
- 50-entry `<PRIOR_ANSWERS>` cap.
- `normalizeQuestion` locked between versions unless explicitly migrated.
- Stale-option guards on both fill path and prompt.
