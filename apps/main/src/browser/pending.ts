import type { Page } from 'playwright';

interface Pending {
  page: Page;
  submitSelector: string | null;
  createdAt: number;
}

const registry = new Map<number, Pending>();
const TTL_MS = 30 * 60 * 1000; // 30 minutes

export function registerPending(appId: number, p: Omit<Pending, 'createdAt'>): void {
  registry.set(appId, { ...p, createdAt: Date.now() });
}

export function takePending(appId: number): Pending | undefined {
  const p = registry.get(appId);
  if (!p) return undefined;
  registry.delete(appId);
  return p;
}

export function peekPending(appId: number): Pending | undefined {
  return registry.get(appId);
}

/**
 * Drop (and best-effort-close) any pending page older than TTL_MS. Returns the
 * count of pages swept. Call this occasionally from the main process or
 * after long idle stretches.
 */
export function sweepExpired(): number {
  const now = Date.now();
  let n = 0;
  for (const [id, p] of registry) {
    if (now - p.createdAt > TTL_MS) {
      p.page.close().catch(() => { /* ignore */ });
      registry.delete(id);
      n++;
    }
  }
  return n;
}

export async function closeAllPending(): Promise<void> {
  for (const [, p] of registry) await p.page.close().catch(() => { /* ignore */ });
  registry.clear();
}

/** Test-only: inspect registry size. */
export function _size(): number {
  return registry.size;
}
