import { AgentSession } from '../session';
import { extractJson } from '../json';
import { checkFabrication, FabricationReport } from './fabrication-guard';
import type { UserProfile } from '../../db/repositories/users';

export type CoverLetterTone = 'neutral' | 'enthusiastic' | 'concise';

export interface DraftCoverLetterInput {
  base_md: string;
  jd_text: string;
  job_title: string;
  job_company: string;
  user_profile: UserProfile;
  tone?: CoverLetterTone;
}

export interface DraftCoverLetterOutput {
  letter_md: string;
  tone_notes: string[];
  fabrication: FabricationReport;
}

const TONE_DESCRIPTIONS: Record<CoverLetterTone, string> = {
  neutral:
    'Professional, warm but measured. No exclamation points. Standard business register.',
  enthusiastic:
    'One extra sentence of specific interest. Slightly warmer verbs. Never sycophantic adjectives about the company.',
  concise:
    'Shave filler. Drop the closing pleasantry. Keep it under 60% of neutral length (aim near the 200-word floor).',
};

function buildSystemPrompt(tone: CoverLetterTone): string {
  return `You are a writing assistant drafting a cover letter inside JobHunt.

STRICT RULES — violations will be rejected:
1. Length: 200-350 words in the letter body. Hard constraint.
2. Every factual claim (company, technology, metric, date, project name) must come
   from the provided <BASE_RESUME> or <USER_PROFILE>. If a fact is not in those
   inputs, you MUST NOT include it. Do not invent specifics to sound impressive.
3. The letter MUST reference (a) at least one specific detail from the
   <JOB_DESCRIPTION> — product name, stack element, team name, or an explicit
   responsibility, AND (b) at least one specific bullet or project from the
   candidate's resume in <BASE_RESUME>.
4. Blocked openers (do not start the letter with any of these — pick something
   specific instead):
   - "I am writing to apply"
   - "I am excited to apply"
   - "Please accept this letter"
   - "My name is"
   - "To whom it may concern"
5. Never use sycophantic adjectives about the company ("a truly remarkable
   company", "world-class", "industry-leading", etc).
6. Tone: ${tone}. ${TONE_DESCRIPTIONS[tone]}

OUTPUT FORMAT — critical:
- Respond with the raw Markdown body of the cover letter only.
- No JSON, no code fences, no "Here is..." prefix, no prose wrapper.
- Do not include a salutation header like "Dear Hiring Manager" unless the tone
  calls for it; one short opening line is preferred. Sign off with the
  candidate's first name.
- If — and only if — you absolutely must return JSON, use this exact shape:
  {"letter_md": "...", "tone_notes": ["..."]}
  and nothing else. Markdown-only is strongly preferred.`;
}

function coerceLetter(raw: string): { letter_md: string; tone_notes: string[] } {
  const trimmed = raw.trim();

  // Case A: the model obeyed and returned raw markdown.
  // Detect JSON-ish responses by checking for a leading { after any code fence.
  const looksLikeJson = /^(```[a-zA-Z0-9_-]*\r?\n)?\s*\{/.test(trimmed);
  if (!looksLikeJson) {
    return { letter_md: trimmed, tone_notes: [] };
  }

  // Case B: model insisted on JSON. Extract and parse.
  const cleaned = extractJson(trimmed);
  try {
    const parsed = JSON.parse(cleaned) as { letter_md?: unknown; tone_notes?: unknown };
    const letter_md =
      typeof parsed.letter_md === 'string' && parsed.letter_md.trim().length > 0
        ? parsed.letter_md
        : trimmed;
    const tone_notes = Array.isArray(parsed.tone_notes)
      ? parsed.tone_notes.filter((x): x is string => typeof x === 'string')
      : [];
    return { letter_md, tone_notes };
  } catch {
    // Case C: it looked like JSON but didn't parse. Treat the raw text as the
    // letter body — the caller will still run the fabrication guard.
    return { letter_md: trimmed, tone_notes: [] };
  }
}

function wordCount(md: string): number {
  return md.trim().split(/\s+/).filter(Boolean).length;
}

export async function draftCoverLetter(
  session: AgentSession,
  input: DraftCoverLetterInput,
): Promise<DraftCoverLetterOutput> {
  const tone: CoverLetterTone = input.tone ?? 'neutral';
  const system = buildSystemPrompt(tone);

  // Slim the profile to the fields actually useful for a cover letter; prevents
  // prompts from ballooning with booleans like `drug_test_consent`.
  const profileSlice = {
    name: input.user_profile.name,
    email: input.user_profile.email,
    location: input.user_profile.location,
    linkedin_url: input.user_profile.linkedin_url,
    github_url: input.user_profile.github_url,
    portfolio_url: input.user_profile.portfolio_url,
    pronouns: input.user_profile.pronouns,
  };

  const user = [
    `<USER_PROFILE>`,
    JSON.stringify(profileSlice, null, 2),
    `</USER_PROFILE>`,
    ``,
    `<BASE_RESUME>`,
    input.base_md,
    `</BASE_RESUME>`,
    ``,
    `<JOB>`,
    `Title: ${input.job_title}`,
    `Company: ${input.job_company}`,
    `</JOB>`,
    ``,
    `<JOB_DESCRIPTION>`,
    input.jd_text,
    `</JOB_DESCRIPTION>`,
  ].join('\n');

  const raw = await session.run(
    [{ role: 'user', content: system + '\n\n' + user }],
    [],
  );

  const { letter_md, tone_notes } = coerceLetter(raw);
  const fabrication = checkFabrication(input.base_md, input.jd_text, letter_md);

  // Soft diagnostic: warn in tone_notes when length falls outside the 200-350
  // band. We do NOT regenerate automatically (the spec defers auto-regen to a
  // later pass); instead, the renderer surfaces the warning alongside the draft.
  const wc = wordCount(letter_md);
  const notes = [...tone_notes];
  if (wc < 200) notes.push(`length_warning: ${wc} words (below 200-word floor)`);
  if (wc > 350) notes.push(`length_warning: ${wc} words (above 350-word ceiling)`);

  return { letter_md, tone_notes: notes, fabrication };
}
