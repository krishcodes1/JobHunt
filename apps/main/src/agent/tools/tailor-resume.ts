import { AgentSession } from '../session';
import { checkFabrication, FabricationReport } from './fabrication-guard';

export interface TailorInput { base_md: string; all_skills_md: string; jd_text: string; }
export interface TailorOutput { tailored_md: string; fabrication: FabricationReport; }

const SYSTEM = `You are a resume-tailoring assistant. Rewrite the user's base resume \
to emphasize experience relevant to the job description. Rules:\n\
- Reorder bullets by relevance.\n\
- Swap skill-section keywords to those from the JD, BUT ONLY if they appear in the \
user's master skills list.\n\
- Rewrite the one-line summary to align with the JD.\n\
- NEVER invent bullets, dates, employers, titles, numbers, or technologies.\n\
Respond with JSON: { "tailored_md": "..." }.`;

export async function tailorResume(session: AgentSession, input: TailorInput): Promise<TailorOutput> {
  const user = `<BASE_RESUME>\n${input.base_md}\n</BASE_RESUME>\n\n<ALL_SKILLS>\n${input.all_skills_md}\n</ALL_SKILLS>\n\n<JOB_DESCRIPTION>\n${input.jd_text}\n</JOB_DESCRIPTION>`;
  const raw = await session.run(
    [{ role: 'user', content: SYSTEM + '\n\n' + user }],
    []
  );
  let parsed: { tailored_md?: unknown };
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`tailorResume: model did not return valid JSON. Raw: ${raw.slice(0, 200)}`);
  }
  if (typeof parsed.tailored_md !== 'string') {
    throw new Error('tailorResume: response JSON missing string field "tailored_md"');
  }
  const fabrication = checkFabrication(input.base_md, input.all_skills_md, parsed.tailored_md);
  return { tailored_md: parsed.tailored_md, fabrication };
}
