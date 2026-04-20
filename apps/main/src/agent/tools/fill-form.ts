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

const SYSTEM = `You are filling out a job application form on behalf of a candidate. You receive:
- the candidate's profile (contact info + work auth status + standard pre-answered questions),
- their tailored resume,
- the job posting details,
- a structured list of form fields with their labels, types, and options.

For each field, either choose a value to fill OR skip it with a reason. Follow these rules strictly:

1. Contact fields (name/email/phone/location/LinkedIn/GitHub/portfolio/pronouns): use the profile values. If a profile value is empty, skip the field with reason "no_value". When a form asks for first/last name separately, split profile.name on the first whitespace.
2. Resume file uploads: skip. The caller uploads the tailored PDF directly.
3. Work-authorization / visa / sponsorship questions: map from profile.work_auth_status and profile.needs_sponsorship. If those profile values are empty, skip with reason "sensitive".

STANDARD QUESTIONS (answer from the matching profile field when set; if empty, skip with reason "no_value"):
- "Are you 18 or older?" / "Age 18+" / similar → profile.over_18 (yes/no)
- "Have you ever been convicted of a felony?" / "Criminal history" / similar → profile.felony_conviction (no/yes/decline → map "decline" to "Prefer not to answer" if that option exists, otherwise skip sensitive)
- "Do you consent to a background check?" / "Background check" → profile.background_check_consent
- "Do you consent to a drug test?" / "Drug test" → profile.drug_test_consent
- "Highest level of education" / "Education" select → profile.highest_education (high_school/associates/bachelors/masters/phd) — match to the option text case-insensitively (e.g. 'bachelors' → "Bachelor's degree")
- "Desired salary" / "Salary expectation" → profile.desired_salary
- "Years of experience" / "Years" → profile.years_experience
- "How did you hear about us?" → profile.how_heard

4. Race / ethnicity / gender / veteran / disability questions: if the field offers "Decline to self-identify" / "Prefer not to answer" / similar, select that option exactly. Otherwise skip with reason "sensitive".
5. Open-ended questions ("Why do you want this job?", etc.): skip with reason "open_ended". EXCEPTION: cover-letter textareas are NOT open-ended — the caller fills them from a pre-generated cover letter. Skip any field whose label or name matches /cover letter|cover_letter|cover-letter|cover note|motivation letter/i with reason "cover_letter" so the caller can handle it.
6. Start-date / relocation questions: use profile values if set, otherwise skip with reason "no_value".
7. For <select> fields, the value MUST exactly match one of the option strings (case-sensitive).
8. Identify the submit button's CSS selector.

SELECTOR RULES — follow exactly or the caller errors out:
- Use ONLY standard CSS selectors.
- PREFER id (#submit-button), then attribute ([type="submit"], [name="apply"]), then class (.btn-apply).
- DO NOT use jQuery-style pseudo-classes like :contains(), :eq(), :first. They are NOT valid CSS.
- DO NOT use text-based matching like 'button:contains("Submit")'. If you can't find a unique id/class/attribute, prefer [type="submit"].
- Every selector you return MUST appear in the FORM_FIELDS list (for field fills) or be a real element on the page (for submitButtonSelector).

Respond with ONLY raw JSON, no code fences, no prose:
{
  "fills": [{"selector": "...", "value": "..."}],
  "skip":  [{"selector": "...", "reason": "sensitive|open_ended|no_value|unknown_type"}],
  "submitButtonSelector": "..."
}`;

export async function fillForm(session: AgentSession, input: FillFormInput): Promise<FillFormOutput> {
  const html = await input.browserPage.content();
  const fields = parseFormFieldsFromHtml(html);

  const prompt = [
    SYSTEM,
    '',
    '<PROFILE>',
    JSON.stringify(input.user, null, 2),
    '</PROFILE>',
    '',
    '<JOB>',
    `Title: ${input.jobTitle}\nCompany: ${input.jobCompany}\n\n${input.jdText}`,
    '</JOB>',
    '',
    '<RESUME>',
    input.resumeMd,
    '</RESUME>',
    '',
    '<FORM_FIELDS>',
    JSON.stringify(fields, null, 2),
    '</FORM_FIELDS>',
  ].join('\n');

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
