import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  GithubOrgAdapter,
  aggregateLanguages,
  parsePackageJson,
  parseRequirementsTxt,
  parseGoMod,
} from '../../../apps/main/src/research/github-org';

const FIXTURES = path.join(__dirname, '../../../fixtures/research');

/**
 * Minimal router-style fetch double. Keyed on URL prefix → (status, body).
 * Unmatched URLs return 404.
 */
function routerFetch(routes: Record<string, { status: number; body: string }>): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input.toString();
    const hit = Object.entries(routes).find(([prefix]) => url.startsWith(prefix));
    const { status, body } = hit?.[1] ?? { status: 404, body: '' };
    return {
      ok: status >= 200 && status < 300,
      status,
      async text() { return body; },
      async json() { return JSON.parse(body); },
    } as unknown as Response;
  }) as unknown as typeof fetch;
}

describe('aggregateLanguages', () => {
  it('counts non-null primary languages across repos', () => {
    const repos = [
      { language: 'Python' }, { language: 'Python' }, { language: 'TypeScript' },
      { language: null }, { language: 'Go' }, { language: 'Python' },
    ] as Parameters<typeof aggregateLanguages>[0];
    expect(aggregateLanguages(repos)).toEqual(['Python', 'TypeScript', 'Go']);
  });
});

describe('parsePackageJson', () => {
  it('returns names from dependencies + devDependencies', () => {
    const text = fs.readFileSync(path.join(FIXTURES, 'github-openai-package.json'), 'utf8');
    const names = parsePackageJson(text);
    expect(names).toEqual(expect.arrayContaining(['next', 'react', 'lodash', 'vite', 'node']));
  });

  it('returns [] on garbage JSON', () => {
    expect(parsePackageJson('not-json')).toEqual([]);
  });
});

describe('parseRequirementsTxt', () => {
  it('parses package names ignoring versions / comments', () => {
    const names = parseRequirementsTxt([
      '# A comment',
      'django>=4.0',
      'fastapi==0.110.0',
      'numpy ~= 1.26',
      '',
      'pytest-cov>=4.0; python_version>="3.8"',
    ].join('\n'));
    expect(names).toEqual(['django', 'fastapi', 'numpy', 'pytest-cov']);
  });
});

describe('parseGoMod', () => {
  it('parses a require block', () => {
    const mod = [
      'module foo',
      'go 1.22',
      'require (',
      '    github.com/gin-gonic/gin v1.9.1',
      '    github.com/labstack/echo v4.11.4',
      ')',
      'require github.com/stretchr/testify v1.8.4',
    ].join('\n');
    expect(parseGoMod(mod)).toEqual(['gin', 'echo', 'testify']);
  });
});

describe('GithubOrgAdapter', () => {
  const reposJson = fs.readFileSync(path.join(FIXTURES, 'github-openai-repos.json'), 'utf8');
  const pkgJson   = fs.readFileSync(path.join(FIXTURES, 'github-openai-package.json'), 'utf8');

  it('filters forks/archived and aggregates languages + allowlisted frameworks', async () => {
    const a = new GithubOrgAdapter();
    const fetchImpl = routerFetch({
      'https://api.github.com/orgs/openai/repos':
        { status: 200, body: reposJson },
      // Manifests for the top 3 by stars (openai-python, evals, tiktoken).
      'https://api.github.com/repos/openai/openai-python/contents/package.json':
        { status: 200, body: pkgJson },
      'https://api.github.com/repos/openai/evals/contents/requirements.txt':
        { status: 200, body: 'django>=4.0\npytorch>=2.0\nsomething-random' },
      'https://api.github.com/repos/openai/tiktoken/contents/go.mod':
        { status: 200, body: 'require github.com/gin-gonic/gin v1.9' },
    });

    const res = await a.fetch('openai', { fetchImpl });
    expect(res).not.toBeNull();
    const d = res!.data;
    expect(d.languages[0]).toBe('Python');
    expect(d.languages).toContain('TypeScript');
    // Frameworks come from the allowlist. `lodash` and `node` are filtered
    // out; `next`, `react`, `vite`, `django`, `pytorch`, `gin` survive.
    expect(d.frameworks).toEqual(expect.arrayContaining(['next', 'react', 'django', 'pytorch']));
    expect(d.frameworks.length).toBeLessThanOrEqual(5);
    expect(d.sourceUrl).toBe('https://github.com/openai');
    expect(res!.source_url).toBe('https://github.com/openai');
  });

  it('returns null on 404', async () => {
    const a = new GithubOrgAdapter();
    const fetchImpl = routerFetch({}); // everything 404
    const res = await a.fetch('nonexistent-org', { fetchImpl });
    expect(res).toBeNull();
  });

  it('returns null when every repo is a fork or archived', async () => {
    const a = new GithubOrgAdapter();
    const dead = JSON.stringify([
      { name: 'a', full_name: 'x/a', fork: true, archived: false, stargazers_count: 0, language: 'Go', html_url: '' },
      { name: 'b', full_name: 'x/b', fork: false, archived: true, stargazers_count: 0, language: 'Go', html_url: '' },
    ]);
    const fetchImpl = routerFetch({
      'https://api.github.com/orgs/x/repos': { status: 200, body: dead },
    });
    const res = await a.fetch('x', { fetchImpl });
    expect(res).toBeNull();
  });

  it('throws on 403 (rate-limited)', async () => {
    const a = new GithubOrgAdapter();
    const fetchImpl = routerFetch({
      'https://api.github.com/orgs/x/repos': { status: 403, body: '' },
    });
    await expect(a.fetch('x', { fetchImpl })).rejects.toThrow(/rate limit/);
  });
});
