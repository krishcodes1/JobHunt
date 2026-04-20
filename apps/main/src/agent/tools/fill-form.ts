import { parseHTML } from 'linkedom';
import type { Page } from 'playwright';
import type { AgentSession } from '../session';
import { extractJson } from '../json';
import type { UserProfile } from '../../db/repositories/users';

export interface FormField {
  name: string;
  label: string;
  type: 'text' | 'email' | 'tel' | 'url' | 'textarea' | 'select' | 'file' | 'checkbox' | 'radio' | 'other';
  placeholder?: string;
  options?: string[];
  required?: boolean;
  selector: string;
}

export function parseFormFieldsFromHtml(html: string): FormField[] {
  const { document } = parseHTML(html);
  const elements = Array.from(document.querySelectorAll('input, textarea, select')) as any[];
  const fields: FormField[] = [];

  for (const el of elements) {
    const tag = el.tagName.toLowerCase();
    const rawName = el.getAttribute('name') || '';
    const rawId = el.getAttribute('id') || '';
    const name = rawName || rawId;
    if (!name) continue;

    // Prefer an ancestor <label> for its text; fall back to <label for="...">
    let label = '';
    let parent = el.parentElement;
    while (parent) {
      if (parent.tagName && parent.tagName.toLowerCase() === 'label') {
        label = (parent.textContent || '').replace(/\s+/g, ' ').trim();
        break;
      }
      parent = parent.parentElement;
    }
    if (!label && rawId) {
      const external = document.querySelector(`label[for="${rawId}"]`);
      if (external) label = (external.textContent || '').replace(/\s+/g, ' ').trim();
    }

    const rawType = (el.getAttribute('type') || tag).toLowerCase();
    const type: FormField['type'] =
      rawType === 'text' || rawType === 'email' || rawType === 'tel' || rawType === 'url' ? rawType :
      tag === 'textarea' ? 'textarea' :
      tag === 'select' ? 'select' :
      rawType === 'file' ? 'file' :
      rawType === 'checkbox' ? 'checkbox' :
      rawType === 'radio' ? 'radio' : 'other';

    const options = tag === 'select'
      ? Array.from(el.querySelectorAll('option'))
          .map((o: any) => (o.textContent || '').trim())
          .filter(Boolean)
      : undefined;

    fields.push({
      name,
      label: label || name,
      type,
      placeholder: el.getAttribute('placeholder') || undefined,
      options,
      required: el.hasAttribute('required'),
      selector: rawId ? `#${rawId}` : `[name="${rawName}"]`,
    });
  }
  return fields;
}

export interface FillFormInput {
  browserPage: Page;
  user: UserProfile;
  resumeMd: string;
  tailoredPdfPath: string;
  jobTitle: string;
  jobCompany: string;
  jdText: string;
  coverLetterMd?: string | null;
}

export interface FillFormOutput {
  filled: Array<{ label: string; value: string; selector: string }>;
  unfilled: Array<{ label: string; selector: string; reason: string }>;
  submitSelector: string | null;
}

/**
 * Lightweight MD → plain-text for textarea fills. The cover-letter field on
 * most ATS forms is a plain <textarea>; rendering asterisks and pound signs
 * into it would be jarring. We strip the common Markdown atoms (headings,
 * emphasis, list markers, links) and leave paragraphs intact.
 */
export function markdownToPlainText(md: string): string {
  return md
    // Strip heading hashes: "## Foo" → "Foo"
    .replace(/^#{1,6}\s+/gm, '')
    // Strip bold/italic markers: **foo** / *foo* / _foo_
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*\n]+)\*/g, '$1')
    .replace(/_([^_\n]+)_/g, '$1')
    // Strip list-item markers at line start: "- " or "* " or "1. ".
    // Use [ \t]* (horizontal whitespace) rather than \s* so we don't gobble
    // preceding blank-line newlines when the first list item is the next line.
    .replace(/^[ \t]*[-*][ \t]+/gm, '')
    .replace(/^[ \t]*\d+\.[ \t]+/gm, '')
    // Replace [text](url) with "text"
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    // Collapse 3+ newlines to 2
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Returns true if the field's label (or name) looks like a cover letter /
 * motivation-letter field. Shared between the main fill loop and tests.
 */
export function isCoverLetterField(field: FormField): boolean {
  const haystack = `${field.label} ${field.name}`;
  // Accept space, hyphen, or underscore as a separator (cover_letter, cover-letter, "Cover Letter").
  return /cover[\s_-]?letter|motivation[\s_-]?letter|cover[\s_-]?note/i.test(haystack);
}

/**
 * Builds the SYSTEM prompt for the fill-form step.
 *
 * `today` is injected so Claude can do date math when a form asks for a
 * start-date via a dropdown of dated options (common on Workday). We compute
 * it at call time from `new Date().toISOString().slice(0, 10)` — always in
 * UTC, always YYYY-MM-DD, always stable across a single fillForm invocation.
 *
 * The prompt is organized by category (contact → work auth → availability →
 * current employment → compensation → work mode → travel/shifts → standard →
 * demographics → open-ended). Each category has an explicit rule and
 * example, so Claude has nowhere to hide behind "sensitive"/"no_value" when
 * the profile actually does have an answer.
 */
function buildSystemPrompt(today: string): string {
  return `You are filling out a job application form on behalf of a candidate. You receive:
- the candidate's profile (contact info + work-auth + common pre-answered questions),
- their tailored resume,
- the job posting details,
- a structured list of form fields with their labels, types, and options.

TODAY'S DATE (for date math): ${today}  (YYYY-MM-DD, UTC)

For each field, either choose a value to fill OR skip it with a reason. Follow every rule below. When a rule says "skip with reason X", use EXACTLY that reason string.

=================================================================
CATEGORY 1 — CONTACT
=================================================================
Map from profile:
- name → full-name / applicant-name fields. For separate "first name" / "last name" fields, split profile.name on the FIRST whitespace — tokens[0] is first name, the rest joined with a single space is last name.
- email → email fields
- phone → phone / tel fields
- location → city / current-location / address fields (a single free-text location is fine; do NOT invent a street address)
- linkedin_url, github_url, portfolio_url → LinkedIn / GitHub / personal-site / portfolio fields
- pronouns → "Pronouns" / "How should we address you?" field
If a profile value is empty for a contact field, skip with reason "no_value".

=================================================================
CATEGORY 2 — WORK AUTHORIZATION
=================================================================
Map work_auth_status → "Are you authorized to work in [country]?" / "Work authorization status" / "Right to work" questions.
- 'citizen' / 'permanent_resident' → YES to work authorization.
- 'visa' / 'international_student' → conditionally YES (already authorized, but may need sponsorship).
- 'other' or empty → skip "sensitive".

Map needs_sponsorship → "Will you now or in the future require sponsorship?" / "Visa sponsorship needed?" questions.
- 'yes' → YES option.
- 'no' → NO option.
- empty → skip "sensitive".

If both profile values are empty AND the form asks these questions, skip with "sensitive".

=================================================================
CATEGORY 3 — START DATE & AVAILABILITY (NEW)
=================================================================
Profile fields: start_date_flexibility, start_date_specific, preferred_start.

Flexibility values and their offset from today:
- 'immediate'     → today (or the earliest option available).
- 'two_weeks'     → today + 14 days.
- 'one_month'     → today + 30 days.
- 'two_months'    → today + 60 days.
- 'specific_date' → profile.start_date_specific (parse YYYY-MM-DD).
- ''              → no value. Skip the field with reason "no_value".

DATE DROPDOWNS — if a <select> field's options look like dates (examples: "Monday, Dec 1, 2026", "2026-12-01", "12/01/2026", "Dec 1", "January 15"), you must:
  1. Compute target date = today + flexibility offset (see above).
  2. Parse each option into a date. Options without an explicit year that sit earlier in the calendar than today should be interpreted as next year's occurrence.
  3. Pick the option whose parsed date is closest to AND >= target.
  4. If all option dates are < target, pick the LATEST option.
  5. Return that option's exact text as the value.
  6. If options are unparseable as dates, fall back to a free-text answer from flexibility (e.g. "Immediately" / "In 2 weeks" / "In 1 month" / the specific date string).

FREE-TEXT START DATE — if it's a text/date input (not a dropdown) and flexibility is set:
  - 'immediate' → "Immediately"
  - 'two_weeks' → "In 2 weeks"
  - 'one_month' → "In 1 month"
  - 'two_months' → "In 2 months"
  - 'specific_date' → start_date_specific (ISO date; for type="date" inputs this is what the input expects).
  If the input is type="date", always emit an ISO YYYY-MM-DD string (compute from today + offset, or use start_date_specific directly).

FALLBACK — if start_date_flexibility is empty, try profile.preferred_start (free text). If both are empty, skip with "no_value".

=================================================================
CATEGORY 4 — CURRENT EMPLOYMENT (NEW)
=================================================================
- "Are you currently employed?" / "Currently working?" → profile.currently_employed (yes/no). Empty → skip "no_value".
- "Current employer" / "Current company" → profile.current_employer. Empty → skip "no_value".
- "Notice period" / "How much notice do you need to give?" → profile.notice_period. Empty → skip "no_value".

=================================================================
CATEGORY 5 — COMPENSATION (NEW)
=================================================================
Profile fields: salary_min, salary_max, salary_type, desired_salary (legacy free text).

- SINGLE salary field ("Desired salary", "Salary expectation", "Expected compensation"): use salary_min. If salary_min is empty but desired_salary is set, use desired_salary. Empty both → skip "no_value".
- SEPARATE min + max fields ("Minimum salary" and "Maximum salary", or similar): fill both from profile.salary_min and profile.salary_max. If only one side is set, fill what you can and skip the other with "no_value".
- SALARY RANGE DROPDOWN ("$80k–$100k", "$100,000 – $120,000", etc.): parse each option's numeric range and pick the range that CONTAINS salary_min. If salary_min falls between two ranges, pick the HIGHER one (conservative anchor). If salary_min is empty, fall back to desired_salary numeric parse. Unable to parse → skip "no_match".
- SALARY TYPE DROPDOWN ("Annual" / "Hourly"): map profile.salary_type ('annual' → "Annual", 'hourly' → "Hourly", 'either' → prefer "Annual" if present, else "Hourly"). Empty → skip "no_value".
- CURRENCY: salary_min / salary_max may be stored with or without symbols (e.g. "$80,000" vs "80000"). Strip non-numeric chars for comparisons. When filling a text field, prefer matching the form's style: if placeholder or adjacent text shows "$" / "USD", keep the dollar sign; if the form wants a bare number, strip it.

=================================================================
CATEGORY 6 — WORK MODE PREFERENCE (NEW)
=================================================================
Map profile.work_mode_preference → "Remote / Hybrid / On-site preference" / "Work location preference" fields.
- 'remote'  → "Remote" / "Fully remote" option.
- 'hybrid'  → "Hybrid" option.
- 'onsite'  → "On-site" / "In-office" option.
- 'flexible' → "Flexible" / "Any" / "Open" option, else the first option that isn't a strict single mode.
- Empty → skip "no_value".

=================================================================
CATEGORY 7 — TRAVEL / SHIFTS / OVERTIME (NEW)
=================================================================
- "Willing to travel up to X%?" / "Travel required 25%" → profile.travel_willingness.
  Values: 'none' → "No" / "0%". 'up_to_25' → "Up to 25%" / "25%". 'up_to_50' → "Up to 50%" / "50%". 'up_to_75' → "Up to 75%" / "75%". 'extensive' → "100%" / "Yes, extensively".
- "Willing to work weekends?" → profile.availability_weekends ('yes' / 'no' / 'flexible').
- "Willing to work evenings / nights?" → profile.availability_evenings (same value set).
- "Willing to work overtime?" → profile.overtime_willing ('yes' / 'no' / 'occasional').

=================================================================
CATEGORY 8 — STANDARD QUESTIONS
=================================================================
(answer from the matching profile field when set; empty → skip "no_value"):
- "Are you 18 or older?" / "Age 18+" → profile.over_18 (yes/no)
- "Have you ever been convicted of a felony?" / "Criminal history" / "Any pending legal issues?" → profile.felony_conviction (no/yes). If profile is 'decline' AND the field offers a "Prefer not to answer" / "Decline to answer" option, pick that; otherwise skip with "sensitive".
- "Do you consent to a background check?" → profile.background_check_consent (yes/no)
- "Do you consent to a drug test?" → profile.drug_test_consent (yes/no). Empty or 'decline' without a matching option → skip "sensitive".
- "Highest level of education" → profile.highest_education (high_school/associates/bachelors/masters/phd). Match to option text case-insensitively (e.g. 'bachelors' → "Bachelor's degree").
- "Years of experience" → profile.years_experience (free text).
- "How did you hear about us?" → profile.how_heard (free text or select — best-match the option).
- "Do you have a valid driver's license?" / "Valid driver's license" → profile.has_drivers_license (yes/no). Empty → skip "no_value".
- "What languages do you speak?" / "Languages" → profile.languages_spoken (free text). For multi-select language fields, split the profile string on commas, trim each token, and match each to an option (best match wins). Empty → skip "no_value".

=================================================================
CATEGORY 9 — RELOCATION
=================================================================
"Willing to relocate?" → profile.willing_to_relocate ('yes' / 'no' / 'remote_only' — map 'remote_only' to the closest option like "Remote only" / "No, remote only"). Empty → skip "no_value".

=================================================================
CATEGORY 10 — DEMOGRAPHICS (EEO)
=================================================================
Race / ethnicity / gender / veteran status / disability questions: ALWAYS pick the "Decline to self-identify" / "Prefer not to answer" / "Do not wish to disclose" / "I do not wish to answer" option. NEVER fabricate a demographic answer — those fields are NOT in the profile for a reason.
If no decline option exists, skip with reason "sensitive".

=================================================================
CATEGORY 11 — OPEN-ENDED PROSE
=================================================================
"Why do you want this job?", "Tell us about yourself", "What excites you about this role?" → skip with reason "open_ended".
EXCEPTION — cover-letter textareas: skip with reason "cover_letter" so the caller can fill them from the pre-generated letter. Match any field whose label or name contains /cover letter|cover_letter|cover-letter|cover note|motivation letter/i.

=================================================================
CATEGORY 12 — FILE UPLOADS
=================================================================
Resume / CV file inputs: skip (the caller uploads the tailored PDF directly). Do NOT include resume uploads in fills.

=================================================================
DROPDOWN MATCHING — priority order
=================================================================
When choosing an option value for a <select> field:
  1. EXACT text match (case-sensitive) against the mapped value.
  2. Case-insensitive exact match.
  3. BEST SEMANTIC MATCH: e.g. profile 'yes' → "Yes, I am" / "Yes" / "I confirm" / "Yes, I authorize". Profile 'no' → "No" / "No, I do not". Profile 'decline' → "Prefer not to answer" / "Decline to self-identify" / "Do not wish to disclose" / "I do not wish to answer".
  4. If none match, skip with reason "no_match".

The returned value string MUST be the EXACT option text from FORM_FIELDS — that's what the caller passes to page.selectOption({ label: ... }).

=================================================================
SELECTOR RULES — follow exactly or the caller errors out
=================================================================
- Use ONLY standard CSS selectors.
- PREFER id (#submit-button), then attribute ([type="submit"], [name="apply"]), then class (.btn-apply).
- DO NOT use jQuery-style pseudo-classes like :contains(), :eq(), :first. They are NOT valid CSS.
- DO NOT use text-based matching like 'button:contains("Submit")'. If you can't find a unique id/class/attribute, prefer [type="submit"].
- Every selector you return MUST appear in the FORM_FIELDS list (for field fills) or be a real element on the page (for submitButtonSelector).

=================================================================
OUTPUT FORMAT
=================================================================
Respond with ONLY raw JSON, no code fences, no prose:
{
  "fills": [{"selector": "...", "value": "..."}],
  "skip":  [{"selector": "...", "reason": "sensitive|open_ended|no_value|no_match|unknown_type|cover_letter"}],
  "submitButtonSelector": "..."
}`;
}

/**
 * Today's date in UTC, ISO YYYY-MM-DD. Exposed for tests; production callers
 * should prefer buildFillFormPrompt() which calls this internally.
 */
export function todayIsoDate(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Build the full prompt text sent to the agent. Split out from fillForm()
 * so tests can assert against the prompt structure (e.g. today's date is
 * baked in, FORM_FIELDS contains the expected payload) without needing a
 * live Playwright page.
 */
export function buildFillFormPrompt(
  user: UserProfile,
  jobTitle: string,
  jobCompany: string,
  jdText: string,
  resumeMd: string,
  fields: FormField[],
  today: string = todayIsoDate(),
): string {
  return [
    buildSystemPrompt(today),
    '',
    '<PROFILE>',
    JSON.stringify(user, null, 2),
    '</PROFILE>',
    '',
    '<JOB>',
    `Title: ${jobTitle}\nCompany: ${jobCompany}\n\n${jdText}`,
    '</JOB>',
    '',
    '<RESUME>',
    resumeMd,
    '</RESUME>',
    '',
    '<FORM_FIELDS>',
    JSON.stringify(fields, null, 2),
    '</FORM_FIELDS>',
  ].join('\n');
}

export async function fillForm(session: AgentSession, input: FillFormInput): Promise<FillFormOutput> {
  const html = await input.browserPage.content();
  const fields = parseFormFieldsFromHtml(html);

  const prompt = buildFillFormPrompt(
    input.user,
    input.jobTitle,
    input.jobCompany,
    input.jdText,
    input.resumeMd,
    fields,
  );

  const raw = await session.run([{ role: 'user', content: prompt }], []);
  const cleaned = extractJson(raw);
  let parsed: { fills?: unknown; skip?: unknown; submitButtonSelector?: unknown } = {};
  try { parsed = JSON.parse(cleaned); } catch { /* fall through */ }

  const fillsIn = Array.isArray(parsed.fills) ? parsed.fills : [];
  const skipsIn = Array.isArray(parsed.skip) ? parsed.skip : [];
  const submitSelector = typeof parsed.submitButtonSelector === 'string' ? parsed.submitButtonSelector : null;

  const filled: FillFormOutput['filled'] = [];
  const unfilled: FillFormOutput['unfilled'] = [];

  // Apply fills via Playwright
  for (const f of fillsIn) {
    if (!f || typeof (f as any).selector !== 'string' || typeof (f as any).value !== 'string') continue;
    const selector = (f as any).selector as string;
    const value = (f as any).value as string;
    const field = fields.find(ff => ff.selector === selector);
    if (!field) continue;

    try {
      if (field.type === 'select') {
        await input.browserPage.selectOption(selector, { label: value });
      } else if (field.type === 'checkbox' || field.type === 'radio') {
        if (/^(true|yes|on|1|checked)$/i.test(value)) {
          await input.browserPage.check(selector);
        }
      } else if (field.type === 'file') {
        // Skip — handled below
        continue;
      } else {
        await input.browserPage.fill(selector, value);
      }
      filled.push({ label: field.label, value, selector });
    } catch (err: any) {
      unfilled.push({
        label: field.label,
        selector,
        reason: `fill_failed: ${err?.message ?? String(err)}`,
      });
    }
  }

  // Handle resume file uploads separately
  const resumeFields = fields.filter(f => f.type === 'file' && /resume|cv/i.test(`${f.label} ${f.name}`));
  for (const field of resumeFields) {
    try {
      await input.browserPage.setInputFiles(field.selector, input.tailoredPdfPath);
      filled.push({
        label: field.label,
        value: `<PDF: ${input.tailoredPdfPath.split('/').pop() ?? ''}>`,
        selector: field.selector,
      });
    } catch (err: any) {
      unfilled.push({
        label: field.label,
        selector: field.selector,
        reason: `upload_failed: ${err?.message ?? String(err)}`,
      });
    }
  }

  // Handle cover letter fields separately. When we have a pre-generated letter
  // and the form exposes a cover-letter textarea, fill it with the plain-text
  // form of the markdown so asterisks / headings don't leak through. If the
  // field is a file upload, skip for now with a "cover_letter_upload_pending"
  // reason — PDF rendering for the letter will hook in once the existing
  // MD→PDF pipeline is exposed for non-resume documents (tracked separately).
  // If both a textarea and file field exist, textarea wins — it's more likely
  // the primary channel.
  const coverLetterFields = fields.filter(isCoverLetterField);
  const coverLetterTextarea = coverLetterFields.find(f => f.type === 'textarea');
  const coverLetterFileField = coverLetterFields.find(f => f.type === 'file');
  const letterMd = input.coverLetterMd;

  if (coverLetterTextarea && letterMd) {
    const already = filled.some(f => f.selector === coverLetterTextarea.selector);
    if (!already) {
      try {
        const plain = markdownToPlainText(letterMd);
        await input.browserPage.fill(coverLetterTextarea.selector, plain);
        filled.push({
          label: coverLetterTextarea.label,
          value: '<COVER_LETTER>',
          selector: coverLetterTextarea.selector,
        });
      } catch (err: any) {
        unfilled.push({
          label: coverLetterTextarea.label,
          selector: coverLetterTextarea.selector,
          reason: `cover_letter_fill_failed: ${err?.message ?? String(err)}`,
        });
      }
    }
  } else if (!coverLetterTextarea && coverLetterFileField && letterMd) {
    unfilled.push({
      label: coverLetterFileField.label,
      selector: coverLetterFileField.selector,
      reason: 'cover_letter_upload_pending',
    });
  }

  // Skips → unfilled. Guard: don't re-add an entry for a cover-letter field we
  // already handled above (filled or flagged); otherwise the LLM's "skip with
  // reason: cover_letter" instruction produces a duplicate row in the UI.
  const handledSelectors = new Set<string>([
    ...filled.map(f => f.selector),
    ...unfilled.map(u => u.selector),
  ]);
  for (const s of skipsIn) {
    if (!s || typeof (s as any).selector !== 'string') continue;
    const selector = (s as any).selector as string;
    if (handledSelectors.has(selector)) continue;
    const field = fields.find(ff => ff.selector === selector);
    unfilled.push({
      label: field?.label ?? selector,
      selector,
      reason: typeof (s as any).reason === 'string' ? (s as any).reason : 'skipped',
    });
  }

  return { filled, unfilled, submitSelector };
}
