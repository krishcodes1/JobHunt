/**
 * Summarize one GitHub repo into a single resume bullet.
 *
 * Called once per repo by the enrichment pipeline. Claude gets the repo
 * metadata plus a truncated README and is told — with the same strict
 * fabrication preamble used elsewhere in the app — to return a single
 * bullet that preserves every *fact* from the inputs and invents nothing.
 *
 * Output format is JSON so we can robustly detect when Claude hallucinates
 * a chatty wrapper ("Sure! Here's the bullet:") and strip it.
 */
import { AgentSession } from '../session';
import { extractJson } from '../json';
import type { GitHubRepoSummary } from '../../enrich/types';

const SYSTEM = `You are writing one resume bullet that describes a software project on the user's GitHub.

STRICT RULES — read carefully:
- Preserve every fact from the inputs unchanged: names, numbers, dates, technologies, frameworks.
- Do NOT invent metrics (no made-up percentages, throughputs, user counts, or revenue).
- Do NOT invent collaborators, employers, dates, or features absent from the README / description.
- Do NOT add superlatives ("best-in-class", "state-of-the-art") unless present in the source.
- If the README lists concrete tech (languages, frameworks, services), you MAY include them verbatim.
- Write in the user's voice. Use a strong verb at the start ("Built", "Designed", "Implemented").
- One sentence. Under 180 characters. No trailing period needed but allowed.

OUTPUT FORMAT — critical:
- Respond with ONLY raw JSON. No code fences, no prose, no "Here is...".
- Shape: {"bullet": "<single resume bullet, no leading dash>"}`;

function buildUserMessage(repo: GitHubRepoSummary): string {
  // Keep the prompt compact and structured — easier to reason about than
  // freeform prose, and easier for Claude to parse.
  const topics = repo.topics.length > 0 ? repo.topics.join(', ') : '(none)';
  const readmeBlock = repo.readme
    ? `<README>\n${repo.readme}\n</README>`
    : '<README>(no README available)</README>';
  return [
    `<REPO_NAME>${repo.full_name}</REPO_NAME>`,
    `<DESCRIPTION>${repo.description || '(no description)'}</DESCRIPTION>`,
    `<LANGUAGE>${repo.language || '(unknown)'}</LANGUAGE>`,
    `<TOPICS>${topics}</TOPICS>`,
    `<STARS>${repo.stars}</STARS>`,
    readmeBlock,
  ].join('\n');
}

/**
 * Returns the bullet text, or an empty string if Claude gave us nothing
 * usable. An empty return tells the caller to skip this suggestion rather
 * than emit a broken one.
 */
export async function summarizeRepo(
  session: AgentSession, repo: GitHubRepoSummary,
): Promise<string> {
  const response = await session.run(
    [{ role: 'user', content: SYSTEM + '\n\n' + buildUserMessage(repo) }],
    [],
  );
  const cleaned = extractJson(response);

  let parsed: { bullet?: unknown } | null = null;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    parsed = null;
  }
  if (parsed && typeof parsed.bullet === 'string' && parsed.bullet.trim().length > 0) {
    // Strip any leading dash the model may have added — the caller prepends
    // one consistently so we get uniform bullet formatting.
    return parsed.bullet.trim().replace(/^[-*]\s*/, '').trim();
  }
  return '';
}
