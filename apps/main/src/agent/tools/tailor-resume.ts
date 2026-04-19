import { AgentSession } from '../session';
import { extractJson } from '../json';
import { checkFabrication, FabricationReport } from './fabrication-guard';

export interface TailorInput { base_md: string; all_skills_md: string; jd_text: string; }
export interface TailorOutput { tailored_md: string; fabrication: FabricationReport; }

const SYSTEM = `You are a resume-tailoring assistant. Rewrite the user's base resume to emphasize experience relevant to the job description.

Rules:
- Reorder bullets by relevance.
- Swap skill-section keywords to those from the JD, BUT ONLY if they appear in the user's master skills list.
- Rewrite the one-line summary to align with the JD.
- NEVER invent bullets, dates, employers, titles, numbers, or technologies.

OUTPUT FORMAT — critical:
- Respond with ONLY raw JSON. No code fences, no triple backticks, no "Here is..." prefix, no prose.
- Your entire response must parse as JSON: {"tailored_md": "..."}`;

export async function tailorResume(session: AgentSession, input: TailorInput): Promise<TailorOutput> {
  const user = `<BASE_RESUME>\n${input.base_md}\n</BASE_RESUME>\n\n<ALL_SKILLS>\n${input.all_skills_md}\n</ALL_SKILLS>\n\n<JOB_DESCRIPTION>\n${input.jd_text}\n</JOB_DESCRIPTION>`;
  const response = await session.run(
    [{ role: 'user', content: SYSTEM + '\n\n' + user }],
    [],
  );

  const cleaned = extractJson(response);

  let parsed: { tailored_md?: unknown } | null = null;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    parsed = null;
  }

  // If we got a usable tailored_md, run the fabrication guard and return.
  if (parsed && typeof parsed.tailored_md === 'string' && parsed.tailored_md.trim().length > 0) {
    const fabrication = checkFabrication(input.base_md, input.all_skills_md, parsed.tailored_md);
    return { tailored_md: parsed.tailored_md, fabrication };
  }

  // Fallback: if parsing failed completely, use the base resume unchanged
  // so the application still produces a valid PDF. The user sees the
  // un-tailored version and can re-apply if they want.
  const fallback = input.base_md;
  const fabrication = checkFabrication(input.base_md, input.all_skills_md, fallback);
  return { tailored_md: fallback, fabrication };
}
