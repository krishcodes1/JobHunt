import { createHash } from 'node:crypto';

/**
 * Normalize a question label for hash-based equality checks.
 *
 * @stability locked — changing this invalidates every stored `question_hash`
 * in `qa_memory`. Do not change without a migration plan to rehash existing
 * rows.
 */
export function normalizeQuestion(label: string): string {
  return label
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\p{P}\p{S}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** sha256 of the normalized question. 64 hex chars, deterministic. */
export function hashQuestion(label: string): string {
  return createHash('sha256').update(normalizeQuestion(label)).digest('hex');
}
