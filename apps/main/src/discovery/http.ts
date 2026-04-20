import { USER_AGENT } from './types';

export interface FetchJsonOptions {
  timeoutMs?: number;
  /**
   * Override the fetch implementation (used by tests). Defaults to the native `fetch`.
   */
  fetchImpl?: typeof fetch;
  /**
   * Sleeper, DI'd for tests. Defaults to `setTimeout`-based sleep.
   */
  sleep?: (ms: number) => Promise<void>;
  /**
   * Max number of retries after the initial attempt on a 429 response.
   * Default 1 — matches the spec's "retry-once-on-429" policy.
   */
  max429Retries?: number;
}

export class HttpError extends Error {
  constructor(public readonly status: number, msg: string) {
    super(msg);
    this.name = 'HttpError';
  }
}

export class RateLimitedError extends Error {
  constructor(msg: string) {
    super(msg);
    this.name = 'RateLimitedError';
  }
}

const defaultSleep = (ms: number) => new Promise<void>(res => setTimeout(res, ms));

/**
 * Fetch a URL and return parsed JSON. Adds the JobHunt User-Agent header,
 * enforces a 10-second default timeout, and retries once on 429 with
 * exponential backoff (2s → 4s, capped at 30s).
 */
export async function fetchJson<T = unknown>(url: string, opts: FetchJsonOptions = {}): Promise<T> {
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const fetchImpl = opts.fetchImpl ?? fetch;
  const sleep = opts.sleep ?? defaultSleep;
  const maxRetries = opts.max429Retries ?? 1;

  let attempt = 0;
  // Base backoff is 2s; double each retry; cap at 30s.
  let backoff = 2_000;

  while (true) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    let res: Response;
    try {
      res = await fetchImpl(url, {
        method: 'GET',
        headers: { 'User-Agent': USER_AGENT, 'Accept': 'application/json' },
        signal: ac.signal,
      });
    } catch (err: any) {
      clearTimeout(timer);
      if (err?.name === 'AbortError') throw new Error(`timeout after ${timeoutMs}ms: ${url}`);
      throw err;
    }
    clearTimeout(timer);

    if (res.status === 429) {
      if (attempt >= maxRetries) {
        throw new RateLimitedError(`rate limited after ${attempt + 1} attempt(s): ${url}`);
      }
      const wait = Math.min(backoff, 30_000);
      await sleep(wait);
      backoff *= 2;
      attempt++;
      continue;
    }

    if (!res.ok) {
      throw new HttpError(res.status, `HTTP ${res.status} from ${url}`);
    }

    return (await res.json()) as T;
  }
}

/**
 * Strip HTML tags and decode a small set of common entities. Used by the
 * Greenhouse adapter since Greenhouse returns job descriptions as HTML.
 */
export function stripHtml(html: string): string {
  if (!html) return '';
  const text = html
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<li[^>]*>/gi, '- ')
    .replace(/<\/li>/gi, '\n')
    .replace(/<[^>]+>/g, '');
  return text
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
