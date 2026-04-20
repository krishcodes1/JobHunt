import { AgentSession } from '../session';
import { extractJson } from '../json';
import { checkFabrication, FabricationReport } from './fabrication-guard';

export type RoundType = 'behavioral' | 'technical' | 'onsite';

export interface PrepQuestion {
  question: string;
  category: 'behavioral' | 'technical';
  why_relevant: string;
}

export interface PrepTalkingPoint {
  topic: string;
  evidence_from_resume: string;
  question_ids: number[];
}

export interface PrepFlashcard {
  concept: string;
  note: string;
}

export interface PrepPack {
  questions: PrepQuestion[];
  talking_points: PrepTalkingPoint[];
  questions_for_them: string[];
  flashcards: PrepFlashcard[];
}

export interface PrepInput {
  base_md: string;
  jd_text: string;
  job_title: string;
  job_company: string;
  round_type: RoundType;
}

export interface PrepOutput extends PrepPack {
  /** Fabrication report computed against talking_points + flashcards combined. */
  fabrication: FabricationReport;
}

const SYSTEM_BASE = `You are an interview-prep assistant inside JobHunt. You help the user rehearse for an upcoming interview by generating a tailored prep pack grounded in (a) the job description and (b) the user's resume.

HARD RULES:
- Do not fabricate company names, technologies, metrics, or dates. Every concrete claim in "talking_points" and "flashcards" must trace back to the user's resume (<BASE_RESUME>) or the job description (<JOB_DESCRIPTION>).
- Do not invent employers, job titles, projects, or numbers the user does not have.
- Prefer specific, JD-grounded content over generic interview advice.
- Never use filler openers ("I'm excited to...", "Let me walk you through..."). Write in plain interview-speak.

WHAT TO GENERATE:
1. Exactly 8 likely questions:
   - 4 behavioral questions rooted in the JD (STAR-friendly, tied to responsibilities mentioned in the JD).
   - 4 role-specific technical questions tied to the JD's stack / requirements.
   For each question: a one-sentence "why_relevant" explaining why this question is likely for THIS role.

2. 3-5 talking points drawn FROM the user's resume bullets.
   - "topic": a short summary phrase.
   - "evidence_from_resume": a short quote or paraphrase of the bullet (must appear in <BASE_RESUME>).
   - "question_ids": an array of integers (1-8) pointing to the question(s) this talking point supports, based on the ordering of the questions array you produce.

3. 3 thoughtful questions FOR the candidate to ask the interviewer.
   - Must be specific to the company + role, grounded in the JD. No generic "what's the culture like" questions.

4. Flashcards:
   - ONLY for round_type="technical". Exactly 5 flashcards, each {concept, note}. Concepts drawn from the JD's technical requirements intersected with the user's resume.
   - For round_type="behavioral" or "onsite": return an EMPTY array. Do NOT invent concepts to fill space.

OUTPUT FORMAT — critical:
- Respond with ONLY raw JSON. No code fences, no triple backticks, no "Here is..." prefix, no prose.
- Your entire response must parse as JSON matching this shape:
{
  "questions": [{"question": "...", "category": "behavioral" | "technical", "why_relevant": "..."}],
  "talking_points": [{"topic": "...", "evidence_from_resume": "...", "question_ids": [1,3]}],
  "questions_for_them": ["...", "...", "..."],
  "flashcards": [{"concept": "...", "note": "..."}]
}`;

function buildSystemPrompt(round: RoundType): string {
  const roundLine = round === 'technical'
    ? 'Round type: TECHNICAL. Emphasize technical depth. Populate flashcards (5 items).'
    : round === 'onsite'
      ? 'Round type: ONSITE. Mix a broader range of behavioral + technical; talking points should show breadth. Flashcards: empty array.'
      : 'Round type: BEHAVIORAL. Lean STAR, emphasize stories from the resume bullets. Flashcards: empty array.';
  return `${SYSTEM_BASE}\n\n${roundLine}`;
}

/**
 * Validate that the parsed object matches the PrepPack shape.
 * Returns null on failure so callers can produce a clear error.
 */
function validatePrepPack(raw: unknown): PrepPack | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;

  if (!Array.isArray(obj.questions)) return null;
  if (!Array.isArray(obj.talking_points)) return null;
  if (!Array.isArray(obj.questions_for_them)) return null;
  if (!Array.isArray(obj.flashcards)) return null;

  const questions: PrepQuestion[] = [];
  for (const q of obj.questions as unknown[]) {
    if (!q || typeof q !== 'object') return null;
    const qo = q as Record<string, unknown>;
    if (typeof qo.question !== 'string') return null;
    if (qo.category !== 'behavioral' && qo.category !== 'technical') return null;
    if (typeof qo.why_relevant !== 'string') return null;
    questions.push({
      question: qo.question,
      category: qo.category,
      why_relevant: qo.why_relevant,
    });
  }

  const talking_points: PrepTalkingPoint[] = [];
  for (const tp of obj.talking_points as unknown[]) {
    if (!tp || typeof tp !== 'object') return null;
    const tpo = tp as Record<string, unknown>;
    if (typeof tpo.topic !== 'string') return null;
    if (typeof tpo.evidence_from_resume !== 'string') return null;
    if (!Array.isArray(tpo.question_ids)) return null;
    const ids: number[] = [];
    for (const id of tpo.question_ids) {
      if (typeof id !== 'number' || !Number.isFinite(id)) return null;
      ids.push(Math.trunc(id));
    }
    talking_points.push({
      topic: tpo.topic,
      evidence_from_resume: tpo.evidence_from_resume,
      question_ids: ids,
    });
  }

  const questions_for_them: string[] = [];
  for (const s of obj.questions_for_them as unknown[]) {
    if (typeof s !== 'string') return null;
    questions_for_them.push(s);
  }

  const flashcards: PrepFlashcard[] = [];
  for (const fc of obj.flashcards as unknown[]) {
    if (!fc || typeof fc !== 'object') return null;
    const fco = fc as Record<string, unknown>;
    if (typeof fco.concept !== 'string') return null;
    if (typeof fco.note !== 'string') return null;
    flashcards.push({ concept: fco.concept, note: fco.note });
  }

  return { questions, talking_points, questions_for_them, flashcards };
}

/**
 * Generate an interview-prep pack for a specific job + round type.
 *
 * Runs the user's local `claude` CLI via the AgentSession, parses a strict
 * JSON response, and runs the fabrication guard against the combined
 * talking_points + flashcards text. The guard is lenient for prep (per
 * spec §5.3): rephrasing the user's resume bullets is fine, but invented
 * companies / technologies / metrics surface as warnings for the UI.
 *
 * Throws a clear error when Claude's output can't be parsed — the UI
 * should surface this with a retry affordance.
 */
export async function prepForInterview(
  session: AgentSession,
  input: PrepInput,
): Promise<PrepOutput> {
  const system = buildSystemPrompt(input.round_type);
  const user = [
    `<BASE_RESUME>\n${input.base_md}\n</BASE_RESUME>`,
    `<JOB_DESCRIPTION>\n${input.jd_text}\n</JOB_DESCRIPTION>`,
    `<JOB_TITLE>${input.job_title}</JOB_TITLE>`,
    `<JOB_COMPANY>${input.job_company}</JOB_COMPANY>`,
    `<ROUND_TYPE>${input.round_type}</ROUND_TYPE>`,
  ].join('\n\n');

  const response = await session.run(
    [{ role: 'user', content: `${system}\n\n${user}` }],
    [],
  );

  const cleaned = extractJson(response);
  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new Error(
      `prepForInterview: model did not return parseable JSON. Raw response (first 200 chars): ${response.slice(0, 200)}`,
    );
  }

  const pack = validatePrepPack(parsed);
  if (!pack) {
    throw new Error(
      'prepForInterview: parsed JSON did not match expected PrepPack shape. Expected {questions, talking_points, questions_for_them, flashcards}.',
    );
  }

  // Enforce: flashcards must be empty for non-technical rounds. If the model
  // slips in flashcards on a behavioral/onsite round we drop them rather than
  // surface fabricated concepts. Spec §5.2: "Omit for behavioral/onsite in v1."
  if (input.round_type !== 'technical' && pack.flashcards.length > 0) {
    pack.flashcards = [];
  }

  // Fabrication guard on combined generated prose. The spec is lenient for
  // prep packs — talking points may rephrase bullets. The guard flags
  // capitalized tokens (companies, technologies, proper nouns) that don't
  // appear in base_md or the JD. We use the JD as the "all_skills_md"
  // analogue so JD-mentioned tech counts as known.
  const combinedGenerated = [
    ...pack.talking_points.map(t => `${t.topic}. ${t.evidence_from_resume}`),
    ...pack.flashcards.map(f => `${f.concept}: ${f.note}`),
  ].join('\n');
  const fabrication = checkFabrication(input.base_md, input.jd_text, combinedGenerated);

  return { ...pack, fabrication };
}
