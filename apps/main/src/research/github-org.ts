import type { AdapterResult, ResearchAdapter, TechSignal } from './types';
import { SIGNAL_TTL } from './types';

/**
 * A small allowlist of "notable frameworks" — only names we'd be willing
 * to put on the subcard. Keeping this curated avoids noise (lodash,
 * mocha, etc.). Extend as we see holes.
 */
const FRAMEWORK_ALLOWLIST = new Set<string>([
  // JS/TS
  'react', 'next', 'nextjs', 'vue', 'svelte', 'angular',
  'express', 'fastify', 'koa', 'nestjs', 'remix',
  'tailwindcss', 'tailwind', 'electron', 'vite',
  // Python
  'django', 'flask', 'fastapi', 'starlette', 'tornado',
  'pytorch', 'torch', 'tensorflow', 'keras', 'jax',
  'pandas', 'numpy', 'scikit-learn', 'transformers',
  // Ruby / Go / Rust / Java
  'rails', 'sinatra', 'hanami',
  'gin', 'echo', 'fiber',
  'actix', 'axum', 'rocket', 'tokio',
  'spring', 'spring-boot', 'play',
]);

type GithubRepo = {
  name: string;
  full_name: string;
  fork: boolean;
  archived: boolean;
  stargazers_count: number;
  language: string | null;
  html_url: string;
};

/**
 * GitHub org adapter. Hits the unauthenticated `/orgs/<slug>/repos` endpoint,
 * filters out forks/archived, aggregates languages, and pulls manifests for
 * the top 3 repos to surface notable frameworks.
 */
export class GithubOrgAdapter implements ResearchAdapter<TechSignal> {
  readonly signal = 'tech' as const;
  readonly ttlSeconds = SIGNAL_TTL.tech;

  async fetch(
    slug: string,
    opts: { fetchImpl?: typeof fetch; signal?: AbortSignal } = {},
  ): Promise<AdapterResult<TechSignal> | null> {
    const f = opts.fetchImpl ?? fetch;
    const orgUrl = `https://github.com/${encodeURIComponent(slug)}`;
    const apiUrl = `https://api.github.com/orgs/${encodeURIComponent(slug)}/repos?per_page=100&type=public&sort=updated`;

    const res = await f(apiUrl, {
      signal: opts.signal,
      headers: {
        'accept': 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'user-agent': 'JobHunt/1.0 (research adapter; +https://github.com/jobhunt)',
      },
    });

    if (res.status === 404) return null;
    if (res.status === 403) throw new Error('GitHub rate limit exceeded');
    if (!res.ok) throw new Error(`GitHub ${res.status}`);

    const repos = (await res.json()) as GithubRepo[];
    const live = repos.filter((r) => !r.fork && !r.archived);
    if (live.length === 0) return null;

    // Top 10 by stars for language aggregation.
    const topByStars = [...live]
      .sort((a, b) => (b.stargazers_count ?? 0) - (a.stargazers_count ?? 0))
      .slice(0, 10);

    const languages = aggregateLanguages(topByStars);

    // Pull manifests from the top 3. Failures are silent — a 404 for
    // package.json just means the repo isn't a Node project.
    const manifestTargets = topByStars.slice(0, 3);
    const manifestReads = await Promise.allSettled(
      manifestTargets.map((r) => readManifests(f, r.full_name, opts.signal)),
    );
    const frameworkHits: string[] = [];
    for (const s of manifestReads) {
      if (s.status === 'fulfilled') frameworkHits.push(...s.value);
    }
    const frameworks = dedupeInOrder(frameworkHits).slice(0, 5);

    return {
      signal: 'tech',
      data: { languages: languages.slice(0, 5), frameworks, sourceUrl: orgUrl },
      source_url: orgUrl,
    };
  }
}

export function aggregateLanguages(repos: GithubRepo[]): string[] {
  const counts = new Map<string, number>();
  for (const r of repos) {
    if (!r.language) continue;
    counts.set(r.language, (counts.get(r.language) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([lang]) => lang);
}

async function readManifests(
  f: typeof fetch,
  fullName: string,
  signal?: AbortSignal,
): Promise<string[]> {
  // We check 3 common manifests in parallel; swallow 404s silently.
  const paths = ['package.json', 'requirements.txt', 'go.mod'];
  const reads = await Promise.allSettled(
    paths.map((p) => fetchFileContents(f, fullName, p, signal)),
  );
  const out: string[] = [];
  for (let i = 0; i < reads.length; i++) {
    const r = reads[i];
    const p = paths[i];
    if (!r || !p) continue;
    if (r.status !== 'fulfilled' || !r.value) continue;
    if (p === 'package.json') out.push(...parsePackageJson(r.value));
    if (p === 'requirements.txt') out.push(...parseRequirementsTxt(r.value));
    if (p === 'go.mod') out.push(...parseGoMod(r.value));
  }
  return out.filter((name) => FRAMEWORK_ALLOWLIST.has(name.toLowerCase()));
}

async function fetchFileContents(
  f: typeof fetch,
  fullName: string,
  path: string,
  signal?: AbortSignal,
): Promise<string | null> {
  const url = `https://api.github.com/repos/${fullName}/contents/${path}`;
  const res = await f(url, {
    signal,
    headers: {
      // `.raw` gets the raw file bytes instead of the base64 contents blob.
      'accept': 'application/vnd.github.raw+json',
      'x-github-api-version': '2022-11-28',
      'user-agent': 'JobHunt/1.0 (research adapter; +https://github.com/jobhunt)',
    },
  });
  if (res.status === 404) return null;
  if (res.status === 403) throw new Error('GitHub rate limit exceeded');
  if (!res.ok) return null;
  return await res.text();
}

export function parsePackageJson(text: string): string[] {
  try {
    const p = JSON.parse(text);
    const names = new Set<string>();
    for (const k of Object.keys(p.dependencies ?? {})) names.add(normalizeName(k));
    for (const k of Object.keys(p.devDependencies ?? {})) names.add(normalizeName(k));
    return [...names];
  } catch {
    return [];
  }
}

export function parseRequirementsTxt(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
    .map((l) => (l.split(/[=<>!~\s;]/)[0] ?? '').trim())
    .filter(Boolean)
    .map(normalizeName);
}

export function parseGoMod(text: string): string[] {
  const out: string[] = [];
  // Both `require foo v1.2.3` and the parenthesized require block.
  const lines = text.split(/\r?\n/);
  let inBlock = false;
  for (const raw of lines) {
    const line = raw.trim();
    if (line.startsWith('require (')) { inBlock = true; continue; }
    if (inBlock && line === ')') { inBlock = false; continue; }
    if (line.startsWith('require ')) {
      const m = line.match(/^require\s+(\S+)/);
      if (m && m[1]) out.push(lastPathSegment(m[1]));
    } else if (inBlock && line && !line.startsWith('//')) {
      const m = line.match(/^(\S+)/);
      if (m && m[1]) out.push(lastPathSegment(m[1]));
    }
  }
  return out.map(normalizeName);
}

function lastPathSegment(importPath: string): string {
  const parts = importPath.split('/');
  return parts[parts.length - 1] ?? importPath;
}

function normalizeName(name: string): string {
  // Strip leading `@scope/`, lowercase, drop common suffixes.
  let n = name.toLowerCase().trim();
  if (n.startsWith('@')) n = n.split('/')[1] ?? n;
  n = n.replace(/^next\.js$/, 'next');
  return n;
}

function dedupeInOrder<T>(xs: T[]): T[] {
  const seen = new Set<T>();
  const out: T[] = [];
  for (const x of xs) {
    if (!seen.has(x)) {
      seen.add(x);
      out.push(x);
    }
  }
  return out;
}
