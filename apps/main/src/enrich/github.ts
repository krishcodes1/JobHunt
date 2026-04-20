/**
 * GitHub enrichment adapter.
 *
 * Pulls the user's top non-fork, non-archived public repos, hydrates the top
 * three with their README, and hands everything off to Claude-backed
 * summarization in `summarize-repo.ts`. The output is a `MarkdownFragment`
 * the preview UI can render.
 *
 * v1 is unauthenticated — GitHub's public API allows 60 requests/hour from a
 * single IP, which is plenty for one enrichment run (~10 requests: 1 list,
 * 6 repo reads piggybacked in the list response, 3 README fetches). The
 * `token` param is accepted for future use and raises the ceiling to
 * 5,000/hour, but we don't ship a UI for it in v1.
 */

import type { AgentSession } from '../agent/session';
import { summarizeRepo } from '../agent/tools/summarize-repo';
import type {
  GitHubRepoApi,
  GitHubRepoSummary,
  MarkdownFragment,
  Suggestion,
} from './types';

const GITHUB_API = 'https://api.github.com';

/** Max repos to surface as suggestions. Not configurable in the UI; see spec. */
const TOP_N = 6;

/** Number of repos to hydrate with a README (expensive-ish — one request each). */
const README_DEPTH = 3;

/** Hard cap on README characters passed to the LLM. A 5 KB slice is enough
 *  to summarize; anything longer is either a book-length README or a binary
 *  blob and only bloats the prompt. */
const MAX_README_CHARS = 5000;

export interface FetchReposOpts {
  /** Optional personal access token. Raises rate limit; v1 wizard doesn't expose this. */
  token?: string | null;
  /** Injectable fetch — makes the unit test a one-liner. */
  fetchFn?: typeof fetch;
  /** Override TOP_N / README_DEPTH, used by tests. */
  topN?: number;
  readmeDepth?: number;
}

function buildHeaders(token?: string | null): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'JobHunt-Desktop',
  };
  if (token && token.trim().length > 0) {
    headers.Authorization = `Bearer ${token.trim()}`;
  }
  return headers;
}

/**
 * Turn an API-shaped repo into our internal summary shape, normalizing
 * nulls to empty strings/arrays so downstream code never has to null-check.
 */
function toSummary(repo: GitHubRepoApi, readme = ''): GitHubRepoSummary {
  return {
    owner: repo.owner?.login ?? '',
    name: repo.name,
    full_name: repo.full_name,
    url: repo.html_url,
    description: repo.description ?? '',
    language: repo.language ?? '',
    topics: Array.isArray(repo.topics) ? repo.topics : [],
    stars: repo.stargazers_count ?? 0,
    readme,
  };
}

/**
 * Filter + rank the raw API response.
 *
 * - Drop forks (`fork === true`).
 * - Drop archived (`archived === true`).
 * - Drop anything with no description AND no chance of a useful README
 *   (we still attempt the README fetch for the top N, but if the
 *   description is empty we need *some* signal at all, and a star count
 *   of zero plus no description usually means "hackathon garbage repo").
 *   We keep repos with description OR stars >= 1, to be safe.
 * - Sort by stars descending, tie-break on name for a deterministic test.
 * - Take the first N.
 */
export function rankRepos(repos: GitHubRepoApi[], topN = TOP_N): GitHubRepoApi[] {
  const viable = repos.filter(r => {
    if (r.fork) return false;
    if (r.archived) return false;
    if (r.private) return false;
    const hasDescription = (r.description ?? '').trim().length > 0;
    const hasSignal = hasDescription || (r.stargazers_count ?? 0) >= 1;
    if (!hasSignal) return false;
    return true;
  });
  viable.sort((a, b) => {
    const byStars = (b.stargazers_count ?? 0) - (a.stargazers_count ?? 0);
    if (byStars !== 0) return byStars;
    return a.name.localeCompare(b.name);
  });
  return viable.slice(0, topN);
}

/**
 * Base64-decode a README `content` payload, strip shields.io badges + HTML
 * comments, then truncate to `MAX_README_CHARS`. Exported for unit tests.
 */
export function normalizeReadme(rawBase64: string): string {
  if (!rawBase64) return '';
  let text = '';
  try {
    // GitHub delivers the content with newlines between base64 lines —
    // Buffer.from handles those transparently.
    text = Buffer.from(rawBase64, 'base64').toString('utf8');
  } catch {
    return '';
  }
  // Drop HTML comments (often YAML-ish frontmatter or invisible hints).
  text = text.replace(/<!--[\s\S]*?-->/g, '');
  // Drop lines that are purely shields.io / badge image references, which
  // just pollute the prompt with noise like "![Build](https://…)".
  text = text
    .split(/\r?\n/)
    .filter(line => {
      const trimmed = line.trim();
      if (/^!\[.*?\]\(https?:\/\/(?:img\.shields\.io|badgen\.net|badge\.fury\.io)\S*\)\s*$/.test(trimmed)) return false;
      return true;
    })
    .join('\n')
    .trim();

  if (text.length > MAX_README_CHARS) {
    text = text.slice(0, MAX_README_CHARS);
  }
  return text;
}

async function fetchJson(url: string, headers: Record<string, string>, fetchFn: typeof fetch): Promise<unknown> {
  const res = await fetchFn(url, { headers });
  if (res.status === 404) {
    throw new Error(`GitHub 404: ${url.replace(GITHUB_API, '')}`);
  }
  if (res.status === 403) {
    // Rate limit — surface the remaining header so the user can see why.
    const remaining = res.headers.get('x-ratelimit-remaining');
    throw new Error(
      `GitHub rate-limited (403). Remaining in window: ${remaining ?? 'unknown'}. ` +
      `Unauthenticated requests cap at 60/hour; wait or supply a token.`,
    );
  }
  if (!res.ok) {
    throw new Error(`GitHub ${res.status}: ${url.replace(GITHUB_API, '')}`);
  }
  return res.json();
}

/**
 * Fetch the user's repos, rank them, then hydrate the top few with READMEs.
 *
 * Split out from the Claude-summarization step so the unit test can exercise
 * pure fetch/filter/normalize behavior without stubbing the LLM.
 */
export async function fetchUserRepos(
  username: string, opts: FetchReposOpts = {},
): Promise<GitHubRepoSummary[]> {
  if (!username || !/^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(username)) {
    throw new Error(`Invalid GitHub username: ${JSON.stringify(username)}`);
  }
  const fetchFn = opts.fetchFn ?? fetch;
  const headers = buildHeaders(opts.token);
  const topN = opts.topN ?? TOP_N;
  const readmeDepth = opts.readmeDepth ?? README_DEPTH;

  const listUrl = `${GITHUB_API}/users/${encodeURIComponent(username)}/repos?per_page=100&sort=updated`;
  const list = (await fetchJson(listUrl, headers, fetchFn)) as GitHubRepoApi[];
  if (!Array.isArray(list)) {
    throw new Error('GitHub user repos response was not an array.');
  }

  const ranked = rankRepos(list, topN);
  const summaries: GitHubRepoSummary[] = ranked.map(r => toSummary(r));

  // Hydrate only the top `readmeDepth` entries with their README. The rest
  // fall back to description-only summarization. Requests run sequentially
  // on purpose — unauth'd GitHub is fine with a few per second but we don't
  // want to hit the abuse detector for a tiny gain.
  for (let i = 0; i < Math.min(readmeDepth, summaries.length); i++) {
    const summary = summaries[i];
    if (!summary) continue;
    try {
      const readmeUrl = `${GITHUB_API}/repos/${encodeURIComponent(summary.owner)}/${encodeURIComponent(summary.name)}/readme`;
      const payload = (await fetchJson(readmeUrl, headers, fetchFn)) as { content?: string };
      summary.readme = normalizeReadme(payload.content ?? '');
    } catch (err) {
      // 404 is common for repos without a README — continue silently.
      // Anything else we log but still proceed; one bad README shouldn't
      // nuke the whole run.
      if (!(err instanceof Error && /404/.test(err.message))) {
        console.warn('[enrich.github] README fetch failed for', summary.full_name, err);
      }
      summary.readme = '';
    }
  }

  return summaries;
}

/**
 * Turn a list of repo summaries into resume bullets via Claude, one call per
 * repo. Each bullet becomes a `Suggestion` targeting `## Projects`.
 *
 * The first suggestion uses `insertionMode: 'append'`, which tells the
 * merger to create a `## Projects` heading if one doesn't already exist.
 * Subsequent suggestions use `'merge'`, which appends bullets under the
 * existing section.
 */
export async function summarizeRepos(
  session: AgentSession, repos: GitHubRepoSummary[],
): Promise<Suggestion[]> {
  const out: Suggestion[] = [];
  for (let i = 0; i < repos.length; i++) {
    const repo = repos[i];
    if (!repo) continue;
    const bullet = await summarizeRepo(session, repo);
    if (!bullet || !bullet.trim()) continue;
    out.push({
      id: `github:${repo.full_name}`,
      kind: 'bullet',
      targetSection: 'Projects',
      insertionMode: out.length === 0 ? 'append' : 'merge',
      markdown: bullet.startsWith('- ') ? bullet : `- ${bullet}`,
      sourceRef: `GitHub: ${repo.full_name}`,
    });
  }
  return out;
}

/**
 * Single entry point for the IPC handler. Fetches, normalizes, summarizes,
 * and bundles a `MarkdownFragment` the preview UI can render directly.
 */
export async function enrichFromGitHub(
  session: AgentSession,
  username: string,
  opts: FetchReposOpts = {},
): Promise<MarkdownFragment> {
  const repos = await fetchUserRepos(username, opts);
  const suggestions = await summarizeRepos(session, repos);
  const sourceText = repos
    .map(r => {
      const parts = [r.full_name, r.description, r.language, r.topics.join(', '), r.readme];
      return parts.filter(Boolean).join('\n');
    })
    .join('\n\n');
  return { suggestions, sourceText };
}
