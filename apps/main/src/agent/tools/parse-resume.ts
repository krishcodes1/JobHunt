import { AgentSession } from '../session';

export interface ParseResumeOutput {
  base_md: string;
  all_skills_md: string;
}

const SYSTEM = `You are converting a plain-text résumé into Markdown. \
STRICT PRESERVATION RULES — read carefully:\n\
- Preserve every word exactly as written. Do NOT paraphrase, summarize, shorten, or expand sentences.\n\
- Preserve every fact unchanged: names, dates, employers, titles, numbers, metrics, descriptions.\n\
- Preserve the original ordering of sections and items.\n\
- You may ONLY add Markdown structure: # for the candidate's name at the top, ## for major section \
headings (Experience, Projects, Education, Skills, etc.), ### for sub-items like individual jobs or projects, \
and - (hyphen) for bullet points where the original text already used bullet markers or line-prefix dashes.\n\
- Extract every technology, tool, language, or framework mentioned anywhere in the résumé into a \
comma-separated list for the skills field — even if they appear in experience bullets rather than a \
dedicated Skills section.\n\
Respond with JSON: { "base_md": "...", "all_skills_md": "..." }.\n\
If you are unsure whether to change something, do not change it. Verbatim wording is the highest priority.`;

export async function parseResume(session: AgentSession, rawText: string): Promise<ParseResumeOutput> {
  const userMsg = `<RESUME_TEXT>\n${rawText}\n</RESUME_TEXT>`;
  const raw = await session.run(
    [{ role: 'user', content: SYSTEM + '\n\n' + userMsg }],
    []
  );

  let parsed: { base_md?: unknown; all_skills_md?: unknown };
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`parseResume: model did not return valid JSON. Raw: ${raw.slice(0, 200)}`);
  }
  if (typeof parsed.base_md !== 'string') {
    throw new Error('parseResume: response JSON missing string field "base_md"');
  }
  if (typeof parsed.all_skills_md !== 'string') {
    throw new Error('parseResume: response JSON missing string field "all_skills_md"');
  }
  return { base_md: parsed.base_md, all_skills_md: parsed.all_skills_md };
}
