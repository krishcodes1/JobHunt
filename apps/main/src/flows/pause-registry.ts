export type PauseKind = 'login' | 'signup' | 'code' | 'validation_fix';

interface Waiter<T = unknown> {
  resolve: (val: T) => void;
  reject: (err: Error) => void;
  timeout: NodeJS.Timeout;
}

const waiters = new Map<string, Waiter<any>>();

function keyOf(appId: number, kind: PauseKind): string {
  return `${appId}:${kind}`;
}

export function waitFor<T>(appId: number, kind: PauseKind, timeoutMs = 5 * 60 * 1000): Promise<T> {
  const k = keyOf(appId, kind);
  // Cancel any in-flight waiter for the same key (shouldn't happen in practice
  // but protects against stuck promises if a handler is retried).
  cancel(appId, kind, 'replaced by a new waiter');

  return new Promise<T>((resolve, reject) => {
    const timeout = setTimeout(() => {
      if (waiters.delete(k)) reject(new Error(`${kind} prompt timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    waiters.set(k, { resolve, reject, timeout });
  });
}

export function deliver(appId: number, kind: PauseKind, value: unknown): boolean {
  const k = keyOf(appId, kind);
  const w = waiters.get(k);
  if (!w) return false;
  waiters.delete(k);
  clearTimeout(w.timeout);
  w.resolve(value);
  return true;
}

export function cancel(appId: number, kind: PauseKind, reason: string): boolean {
  const k = keyOf(appId, kind);
  const w = waiters.get(k);
  if (!w) return false;
  waiters.delete(k);
  clearTimeout(w.timeout);
  w.reject(new Error(reason));
  return true;
}

/** Test-only */
export function _size(): number { return waiters.size; }
