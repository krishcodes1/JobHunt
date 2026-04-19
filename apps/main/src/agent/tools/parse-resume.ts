import { AgentSession } from '../session';

export interface ParseResumeOutput {
  base_md: string;
  all_skills_md: string;
}

const SYSTEM = `You are converting a plain-text résumé into Markdown.

STRICT PRESERVATION RULES — read carefully:
- Preserve every word exactly as written. Do NOT paraphrase, summarize, shorten, or expand sentences.
- Preserve every fact unchanged: names, dates, employers, titles, numbers, metrics, descriptions.
- Preserve the original ordering of sections and items.
- You may ONLY add Markdown structure: # for the candidate's name at the top, ## for major section headings (Experience, Projects, Education, Skills, etc.), ### for sub-items like individual jobs or projects, and - (hyphen) for bullet points where the original text already used bullet markers or line-prefix dashes.
- Extract every technology, tool, language, or framework mentioned anywhere in the résumé into a comma-separated list for the skills field.

OUTPUT FORMAT — critical:
- Respond with ONLY raw JSON. No code fences, no triple backticks, no "Here is..." prefix, no explanatory prose.
- Your entire response must parse as JSON with this exact shape: {"base_md": "...", "all_skills_md": "..."}
- If you are unsure whether to change something, do not change it. Verbatim wording is the highest priority.`;

/**
 * Strip common wrappers Claude sometimes adds around raw JSON responses:
 * markdown code fences, leading "Here is..." prose, trailing commentary.
 */
export function extractJson(raw: string): string {
  let text = raw.trim();

  if (text.startsWith('```')) {
    text = text.replace(/^```(?:[a-zA-Z0-9_-]+)?\r?\n?/, '');
  }
  if (text.endsWith('```')) {
    text = text.replace(/\r?\n?```\s*$/, '');
  }

  const firstBrace = text.indexOf('{');
  const lastBrace = text.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    text = text.slice(firstBrace, lastBrace + 1);
  }

  return text.trim();
}

/**
 * Parse a résumé (plain text) into Markdown + a skills list using Claude.
 *
 * Robust to common Claude response quirks: code fences, prose wrappers,
 * missing fields. If the response cannot be parsed at all, falls back to
 * returning the raw text as `base_md` with empty skills — so the user
 * always sees their content in the editor and can fix it manually.
 */
export async function parseResume(
  session: AgentSession,
  rawText: string,
): Promise<ParseResumeOutput> {
  const userMsg = `<RESUME_TEXT>\n${rawText}\n</RESUME_TEXT>`;
  const response = await session.run(
    [{ role: 'user', content: SYSTEM + '\n\n' + userMsg }],
    [],
  );

  const cleaned = extractJson(response);

  let parsed: { base_md?: unknown; all_skills_md?: unknown } | null = null;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    parsed = null;
  }

  if (parsed && typeof parsed.base_md === 'string' && parsed.base_md.trim().length > 0) {
    return {
      base_md: parsed.base_md,
      all_skills_md: typeof parsed.all_skills_md === 'string' ? parsed.all_skills_md : '',
    };
  }

  return { base_md: rawText, all_skills_md: '' };
}
