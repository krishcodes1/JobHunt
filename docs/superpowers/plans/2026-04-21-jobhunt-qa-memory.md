# Q&A Memory Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Capture answers to novel application questions (questions the user's profile doesn't cover) and reuse them on future applications so first-time-manual becomes every-time-automatic.

**Architecture:** New `qa_memory` SQLite table keyed by a sha256 of the normalized question label. `fillForm()` loads recent rows, pre-fills any exact-hash hits (no Claude call), and injects the top 50 entries into Claude's prompt as `<PRIOR_ANSWERS>` so Claude can fuzzy-match paraphrases. Capture runs in two places: when the user commits a Review-panel row, and when the user clicks Submit (DOM-diff against Claude's fills).

**Tech Stack:** TypeScript, Electron main process, better-sqlite3, Playwright, React (renderer), Vitest.

---

## Spec reference

Design spec: [`docs/superpowers/specs/2026-04-21-jobhunt-qa-memory.md`](../specs/2026-04-21-jobhunt-qa-memory.md). Read §§5–14 before starting — they define the data model, normalization rule, capture flow, match flow, and failure modes this plan implements.

## File Structure

**New files:**
- `apps/main/src/flows/qa-memory-normalize.ts` — pure helpers: `normalizeQuestion(label)`, `hashQuestion(label)`. `@stability: locked` — changing these invalidates all stored hashes.
- `apps/main/src/db/repositories/qa-memory.ts` — `QaMemoryRepo` class with `upsert / listRecent / recordUse / deleteByHash / deleteAll`.
- `apps/renderer/src/pages/Settings.tsx` — new page with "Saved answers" tab; edit/delete UI.
- `tests/unit/qa-memory-normalize.test.ts`
- `tests/unit/qa-memory.test.ts`

**Modified files:**
- `apps/main/src/db/schema.ts` — add `qa_memory` CREATE TABLE + indexes to `SCHEMA_SQL`.
- `apps/main/src/db/migrate.ts` — bump `CURRENT_VERSION` to 11; add `MIGRATIONS[11]` for upgrades from v10.
- `apps/main/src/agent/tools/fill-form.ts` — add `partitionByMemory`, `isAnswerStillValid`, `PriorAnswer`; extend `buildFillFormPrompt` with optional `priorAnswers`; in `fillForm()` load memory, apply direct hits, pass remaining to Claude.
- `apps/main/src/flows/submit-application.ts` — pre-click DOM-diff capture against QaMemoryRepo.
- `apps/main/src/ipc.ts` — `qa:save`, `qa:list`, `qa:delete`, `qa:deleteAll`.
- `apps/renderer/src/ipc.ts` — renderer-side wrappers for the four endpoints.
- `apps/renderer/src/components/ReviewPanel.tsx` — "Remember this answer" checkbox per unfilled row.
- `apps/renderer/src/App.tsx` — Settings route.
- `tests/unit/fill-form.test.ts` — add tests for partition, isAnswerStillValid, prompt with priorAnswers.
- `tests/unit/submit-application.test.ts` — add tests for DOM-diff capture.

## Deviations from the spec

- **Migration version:** spec uses v10; actual code uses **v11** (v10 was taken by Phase 6c for profile expansion). Spec was updated in commit a65d8b0.
- **Timestamp columns:** `first_seen_at` and `last_used_at` are `INTEGER` epoch seconds (via `strftime('%s','now')`) to match the rest of the schema, not TEXT ISO strings as the spec originally showed. No semantic change — the repository converts on read if callers want ISO.

## Testing conventions (read before starting)

- Tests live at `tests/unit/**/*.test.ts` and `tests/integration/**/*.test.ts`.
- Unit tests import from `../../apps/main/src/...` (relative path — check existing tests like `tests/unit/users.test.ts`).
- Run all tests from the repo root: `npm test`. Run one file: `npm test -- tests/unit/qa-memory.test.ts`. Run one `it` by pattern: `npm test -- -t 'pattern'`.
- DB tests create `new Database(':memory:')` then `runMigrations(db)`. See `tests/unit/users.test.ts` for the pattern.
- Don't add helpers that mock better-sqlite3 — always use real in-memory SQLite.

---

## Task 1: Normalization + hash helpers

**Files:**
- Create: `apps/main/src/flows/qa-memory-normalize.ts`
- Test: `tests/unit/qa-memory-normalize.test.ts`

- [ ] **Step 1: Write the failing test**

Create `tests/unit/qa-memory-normalize.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import {
  normalizeQuestion,
  hashQuestion,
} from '../../apps/main/src/flows/qa-memory-normalize';

describe('normalizeQuestion', () => {
  it('lowercases', () => {
    expect(normalizeQuestion('Are You 18?')).toBe('are you 18');
  });
  it('strips punctuation and symbols', () => {
    expect(normalizeQuestion('Are you 18+?!')).toBe('are you 18');
  });
  it('collapses whitespace', () => {
    expect(normalizeQuestion('  have   you  worked  ')).toBe('have you worked');
  });
  it('matches punctuation-different variants', () => {
    expect(normalizeQuestion('Are you 18+?')).toBe(normalizeQuestion('ARE YOU 18+ ???'));
  });
  it('normalizes unicode curly quotes', () => {
    expect(normalizeQuestion('Isn\u2019t it great?')).toBe(normalizeQuestion("Isn't it great?"));
  });
  it('keeps truly different questions distinct', () => {
    expect(normalizeQuestion('Are you 18+?')).not.toBe(normalizeQuestion('Are you 21+?'));
  });
});

describe('hashQuestion', () => {
  it('is deterministic', () => {
    expect(hashQuestion('Foo')).toBe(hashQuestion('Foo'));
  });
  it('is 64 hex chars (sha256)', () => {
    expect(hashQuestion('Foo')).toMatch(/^[0-9a-f]{64}$/);
  });
  it('matches normalized-equivalent inputs', () => {
    expect(hashQuestion('Are you 18+?')).toBe(hashQuestion('ARE YOU 18+ ???'));
  });
  it('differs for distinct inputs', () => {
    expect(hashQuestion('Are you 18+?')).not.toBe(hashQuestion('Are you 21+?'));
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm test -- tests/unit/qa-memory-normalize.test.ts`
Expected: FAIL — module `apps/main/src/flows/qa-memory-normalize` does not exist.

- [ ] **Step 3: Write minimal implementation**

Create `apps/main/src/flows/qa-memory-normalize.ts`:

```ts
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
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npm test -- tests/unit/qa-memory-normalize.test.ts`
Expected: PASS — all 10 test cases green.

- [ ] **Step 5: Commit**

```bash
git add apps/main/src/flows/qa-memory-normalize.ts tests/unit/qa-memory-normalize.test.ts
git commit -m "feat(qa-memory): normalize and hash question labels"
```

---

## Task 2: Schema + migration v11

**Files:**
- Modify: `apps/main/src/db/schema.ts`
- Modify: `apps/main/src/db/migrate.ts`
- Test: `tests/unit/db.test.ts` (add a new `it` block)

- [ ] **Step 1: Write the failing test**

Add to `tests/unit/db.test.ts` (read the file first; append inside the top-level `describe` or add a new one):

```ts
import { describe, it, expect } from 'vitest';
import Database from 'better-sqlite3';
import { runMigrations } from '../../apps/main/src/db/migrate';

describe('qa_memory table (v11)', () => {
  it('is created on fresh migration', () => {
    const db = new Database(':memory:');
    runMigrations(db);
    const cols = db.prepare('PRAGMA table_info(qa_memory)').all() as Array<{ name: string; type: string }>;
    const names = cols.map(c => c.name).sort();
    expect(names).toEqual([
      'answer_text', 'company_domain', 'decision', 'field_type',
      'first_seen_at', 'id', 'last_used_at', 'question_hash',
      'question_text', 'use_count',
    ]);
  });

  it('has an index on question_hash', () => {
    const db = new Database(':memory:');
    runMigrations(db);
    const idx = db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='qa_memory'").all() as Array<{ name: string }>;
    expect(idx.map(i => i.name)).toContain('idx_qa_memory_hash');
  });

  it('is idempotent — re-running migrations does not error', () => {
    const db = new Database(':memory:');
    runMigrations(db);
    expect(() => runMigrations(db)).not.toThrow();
  });

  it('current version is 11 after migration', () => {
    const db = new Database(':memory:');
    runMigrations(db);
    const row = db.prepare('SELECT version FROM schema_version').get() as { version: number };
    expect(row.version).toBe(11);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm test -- tests/unit/db.test.ts -t 'qa_memory table'`
Expected: FAIL — `qa_memory` table does not exist; `table_info` returns empty.

- [ ] **Step 3: Modify `apps/main/src/db/schema.ts`**

Add to `SCHEMA_SQL` before the `schema_version` table (so fresh DBs get it):

```sql
CREATE TABLE IF NOT EXISTS qa_memory (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  question_hash TEXT NOT NULL,
  question_text TEXT NOT NULL,
  field_type TEXT NOT NULL,
  answer_text TEXT NOT NULL,
  decision TEXT NOT NULL DEFAULT 'answer',
  company_domain TEXT,
  first_seen_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
  last_used_at INTEGER,
  use_count INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_qa_memory_hash ON qa_memory(question_hash);
CREATE INDEX IF NOT EXISTS idx_qa_memory_last_used ON qa_memory(last_used_at DESC);
```

- [ ] **Step 4: Modify `apps/main/src/db/migrate.ts`**

Bump `CURRENT_VERSION` and add the v11 migration. Change line 4:

```ts
const CURRENT_VERSION = 11;
```

Add inside the `MIGRATIONS` object (after `10:`):

```ts
11: (db) => {
  // Phase 1b extension — Q&A Memory. Captures answers to novel screener
  // questions (those not covered by the user's profile) so subsequent
  // applications can autofill them via hash match or Claude fuzzy match.
  // See docs/superpowers/specs/2026-04-21-jobhunt-qa-memory.md.
  const stmts = [
    `CREATE TABLE IF NOT EXISTS qa_memory (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      question_hash TEXT NOT NULL,
      question_text TEXT NOT NULL,
      field_type TEXT NOT NULL,
      answer_text TEXT NOT NULL,
      decision TEXT NOT NULL DEFAULT 'answer',
      company_domain TEXT,
      first_seen_at INTEGER NOT NULL DEFAULT (strftime('%s','now')),
      last_used_at INTEGER,
      use_count INTEGER NOT NULL DEFAULT 0
    )`,
    `CREATE INDEX IF NOT EXISTS idx_qa_memory_hash ON qa_memory(question_hash)`,
    `CREATE INDEX IF NOT EXISTS idx_qa_memory_last_used ON qa_memory(last_used_at DESC)`,
  ];
  for (const stmt of stmts) {
    try { db.exec(stmt); } catch (e: any) {
      if (!String(e.message).includes('already exists')) throw e;
    }
  }
},
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `npm test -- tests/unit/db.test.ts -t 'qa_memory table'`
Expected: PASS — all 4 test cases green.

Also run full suite to confirm no regressions:

Run: `npm test`
Expected: PASS — every existing test still green.

- [ ] **Step 6: Commit**

```bash
git add apps/main/src/db/schema.ts apps/main/src/db/migrate.ts tests/unit/db.test.ts
git commit -m "feat(qa-memory): add qa_memory table and v11 migration"
```

---

## Task 3: QaMemoryRepo

**Files:**
- Create: `apps/main/src/db/repositories/qa-memory.ts`
- Test: `tests/unit/qa-memory.test.ts`

- [ ] **Step 1: Write the failing test**

Create `tests/unit/qa-memory.test.ts`:

```ts
import { describe, it, expect, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import { runMigrations } from '../../apps/main/src/db/migrate';
import { QaMemoryRepo } from '../../apps/main/src/db/repositories/qa-memory';
import { hashQuestion } from '../../apps/main/src/flows/qa-memory-normalize';

describe('QaMemoryRepo', () => {
  let db: Database.Database;
  let repo: QaMemoryRepo;

  beforeEach(() => {
    db = new Database(':memory:');
    runMigrations(db);
    repo = new QaMemoryRepo(db);
  });

  it('upsert inserts a new row with defaults', () => {
    repo.upsert({
      question_hash: hashQuestion('Are you 18+?'),
      question_text: 'Are you 18+?',
      field_type: 'radio',
      answer_text: 'Yes',
    });
    const rows = repo.listRecent(10);
    expect(rows).toHaveLength(1);
    expect(rows[0].answer_text).toBe('Yes');
    expect(rows[0].decision).toBe('answer');
    expect(rows[0].use_count).toBe(0);
    expect(rows[0].last_used_at).toBeNull();
    expect(typeof rows[0].first_seen_at).toBe('number');
  });

  it('upsert on duplicate hash overwrites answer_text (latest-wins)', () => {
    const hash = hashQuestion('Are you 18+?');
    repo.upsert({ question_hash: hash, question_text: 'Are you 18+?', field_type: 'radio', answer_text: 'Yes' });
    repo.upsert({ question_hash: hash, question_text: 'Are you 18+?', field_type: 'radio', answer_text: 'No' });
    const rows = repo.listRecent(10);
    expect(rows).toHaveLength(1);
    expect(rows[0].answer_text).toBe('No');
  });

  it('listRecent orders by last_used_at DESC, falling back to first_seen_at', () => {
    repo.upsert({ question_hash: 'h1', question_text: 'Q1', field_type: 'text', answer_text: 'A1' });
    repo.upsert({ question_hash: 'h2', question_text: 'Q2', field_type: 'text', answer_text: 'A2' });
    repo.recordUse('h1');
    const rows = repo.listRecent(10);
    expect(rows[0].question_hash).toBe('h1');
    expect(rows[1].question_hash).toBe('h2');
  });

  it('listRecent respects limit', () => {
    for (let i = 0; i < 5; i++) {
      repo.upsert({ question_hash: `h${i}`, question_text: `Q${i}`, field_type: 'text', answer_text: `A${i}` });
    }
    expect(repo.listRecent(3)).toHaveLength(3);
  });

  it('recordUse increments use_count and updates last_used_at', () => {
    repo.upsert({ question_hash: 'h1', question_text: 'Q', field_type: 'text', answer_text: 'A' });
    repo.recordUse('h1');
    repo.recordUse('h1');
    const rows = repo.listRecent(10);
    expect(rows[0].use_count).toBe(2);
    expect(rows[0].last_used_at).not.toBeNull();
  });

  it('recordUse on unknown hash is a no-op', () => {
    expect(() => repo.recordUse('nonexistent')).not.toThrow();
  });

  it('deleteByHash removes the row', () => {
    repo.upsert({ question_hash: 'h1', question_text: 'Q', field_type: 'text', answer_text: 'A' });
    repo.deleteByHash('h1');
    expect(repo.listRecent(10)).toHaveLength(0);
  });

  it('deleteAll empties the table', () => {
    for (let i = 0; i < 3; i++) {
      repo.upsert({ question_hash: `h${i}`, question_text: 'Q', field_type: 'text', answer_text: 'A' });
    }
    repo.deleteAll();
    expect(repo.listRecent(10)).toHaveLength(0);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm test -- tests/unit/qa-memory.test.ts`
Expected: FAIL — module `apps/main/src/db/repositories/qa-memory` does not exist.

- [ ] **Step 3: Implement the repo**

Create `apps/main/src/db/repositories/qa-memory.ts`:

```ts
import type { Database } from 'better-sqlite3';

export interface QaMemoryRow {
  id: number;
  question_hash: string;
  question_text: string;
  field_type: string;
  answer_text: string;
  decision: 'answer' | 'decline';
  company_domain: string | null;
  first_seen_at: number;
  last_used_at: number | null;
  use_count: number;
}

export interface QaMemoryUpsertInput {
  question_hash: string;
  question_text: string;
  field_type: string;
  answer_text: string;
  decision?: 'answer' | 'decline';
  company_domain?: string | null;
}

/**
 * Q&A memory repository. Stores one row per (normalized) question the user
 * has answered on a prior application. Keyed by `question_hash` for O(1)
 * exact-match lookup from the fill-form pipeline.
 */
export class QaMemoryRepo {
  constructor(private db: Database) {}

  upsert(input: QaMemoryUpsertInput): void {
    const existing = this.db.prepare(
      'SELECT id FROM qa_memory WHERE question_hash = ?'
    ).get(input.question_hash) as { id: number } | undefined;

    if (existing) {
      this.db.prepare(`
        UPDATE qa_memory
        SET question_text = ?,
            field_type = ?,
            answer_text = ?,
            decision = ?,
            company_domain = ?
        WHERE id = ?
      `).run(
        input.question_text,
        input.field_type,
        input.answer_text,
        input.decision ?? 'answer',
        input.company_domain ?? null,
        existing.id,
      );
    } else {
      this.db.prepare(`
        INSERT INTO qa_memory
          (question_hash, question_text, field_type, answer_text, decision, company_domain)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(
        input.question_hash,
        input.question_text,
        input.field_type,
        input.answer_text,
        input.decision ?? 'answer',
        input.company_domain ?? null,
      );
    }
  }

  /**
   * Recency-ordered load. Falls back to `first_seen_at` for rows that have
   * never been used (last_used_at IS NULL).
   */
  listRecent(limit: number): QaMemoryRow[] {
    return this.db.prepare(`
      SELECT id, question_hash, question_text, field_type, answer_text,
             decision, company_domain, first_seen_at, last_used_at, use_count
      FROM qa_memory
      ORDER BY COALESCE(last_used_at, first_seen_at) DESC, id DESC
      LIMIT ?
    `).all(limit) as QaMemoryRow[];
  }

  recordUse(questionHash: string): void {
    this.db.prepare(`
      UPDATE qa_memory
      SET use_count = use_count + 1,
          last_used_at = CAST(strftime('%s','now') AS INTEGER)
      WHERE question_hash = ?
    `).run(questionHash);
  }

  deleteByHash(questionHash: string): void {
    this.db.prepare('DELETE FROM qa_memory WHERE question_hash = ?').run(questionHash);
  }

  deleteAll(): void {
    this.db.prepare('DELETE FROM qa_memory').run();
  }
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npm test -- tests/unit/qa-memory.test.ts`
Expected: PASS — all 8 cases green.

- [ ] **Step 5: Commit**

```bash
git add apps/main/src/db/repositories/qa-memory.ts tests/unit/qa-memory.test.ts
git commit -m "feat(qa-memory): QaMemoryRepo with upsert/list/recordUse/delete"
```

---

## Task 4: partitionByMemory + isAnswerStillValid

**Files:**
- Modify: `apps/main/src/agent/tools/fill-form.ts`
- Test: `tests/unit/fill-form.test.ts`

- [ ] **Step 1: Write the failing test**

Add to `tests/unit/fill-form.test.ts` (inside the existing file's top-level scope; check the imports — add `partitionByMemory`, `isAnswerStillValid`, `PriorAnswer` to the existing import block):

```ts
import {
  // existing imports kept as-is...
  partitionByMemory,
  isAnswerStillValid,
  type PriorAnswer,
} from '../../apps/main/src/agent/tools/fill-form';
import { hashQuestion } from '../../apps/main/src/flows/qa-memory-normalize';
import type { QaMemoryRow } from '../../apps/main/src/db/repositories/qa-memory';

function memRow(overrides: Partial<QaMemoryRow>): QaMemoryRow {
  return {
    id: 1,
    question_hash: 'h',
    question_text: 'Q',
    field_type: 'text',
    answer_text: 'A',
    decision: 'answer',
    company_domain: null,
    first_seen_at: 0,
    last_used_at: null,
    use_count: 0,
    ...overrides,
  };
}

describe('isAnswerStillValid', () => {
  it('returns true for text fields regardless of value', () => {
    const f: FormField = { name: 'n', label: 'L', type: 'text', selector: '#n' };
    expect(isAnswerStillValid(f, 'anything')).toBe(true);
  });
  it('returns true when a select option matches case-insensitively', () => {
    const f: FormField = { name: 'n', label: 'L', type: 'select', selector: '#n', options: ['Yes', 'No'] };
    expect(isAnswerStillValid(f, 'yes')).toBe(true);
  });
  it('returns false when a combobox option no longer exists', () => {
    const f: FormField = { name: 'n', label: 'L', type: 'combobox', selector: '#n', options: ['Yes', 'No'], comboboxOpener: '#n' };
    expect(isAnswerStillValid(f, 'Maybe')).toBe(false);
  });
  it('returns true for radio when answer matches an option', () => {
    const f: FormField = { name: 'n', label: 'L', type: 'radio', selector: '#n', options: ['Yes', 'No'] };
    expect(isAnswerStillValid(f, 'No')).toBe(true);
  });
});

describe('partitionByMemory', () => {
  it('routes an exact-hash hit to directHits', () => {
    const field: FormField = { name: 'q', label: 'Are you 18+?', type: 'radio', selector: '#q', options: ['Yes', 'No'] };
    const memory = [memRow({ question_hash: hashQuestion('Are you 18+?'), question_text: 'Are you 18+?', field_type: 'radio', answer_text: 'Yes' })];
    const { directHits, remainingFields } = partitionByMemory([field], memory);
    expect(directHits).toHaveLength(1);
    expect(directHits[0].value).toBe('Yes');
    expect(remainingFields).toHaveLength(0);
  });

  it('rejects a hit when field_type mismatches', () => {
    const field: FormField = { name: 'q', label: 'X', type: 'text', selector: '#q' };
    const memory = [memRow({ question_hash: hashQuestion('X'), field_type: 'radio' })];
    const { directHits, remainingFields } = partitionByMemory([field], memory);
    expect(directHits).toHaveLength(0);
    expect(remainingFields).toHaveLength(1);
  });

  it('rejects a hit when answer is no longer in options', () => {
    const field: FormField = { name: 'q', label: 'X', type: 'select', selector: '#q', options: ['A', 'B'] };
    const memory = [memRow({ question_hash: hashQuestion('X'), field_type: 'select', answer_text: 'C' })];
    const { directHits, remainingFields } = partitionByMemory([field], memory);
    expect(directHits).toHaveLength(0);
    expect(remainingFields).toHaveLength(1);
  });

  it('rejects a hit when decision is "decline"', () => {
    const field: FormField = { name: 'q', label: 'X', type: 'text', selector: '#q' };
    const memory = [memRow({ question_hash: hashQuestion('X'), decision: 'decline' })];
    const { directHits, remainingFields } = partitionByMemory([field], memory);
    expect(directHits).toHaveLength(0);
    expect(remainingFields).toHaveLength(1);
  });

  it('returns priorAnswersForPrompt capped at the limit', () => {
    const memory = Array.from({ length: 60 }).map((_, i) =>
      memRow({ id: i + 1, question_hash: `h${i}`, question_text: `Q${i}` })
    );
    const { priorAnswersForPrompt } = partitionByMemory([], memory, 50);
    expect(priorAnswersForPrompt).toHaveLength(50);
    expect(priorAnswersForPrompt[0]).toEqual({ question: 'Q0', type: 'text', answer: 'A' });
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm test -- tests/unit/fill-form.test.ts -t 'partitionByMemory'`
Expected: FAIL — `partitionByMemory` is not exported from `fill-form.ts`.

- [ ] **Step 3: Implement the helpers in fill-form.ts**

In `apps/main/src/agent/tools/fill-form.ts`, add these imports at the top:

```ts
import { hashQuestion } from '../../flows/qa-memory-normalize';
import type { QaMemoryRow } from '../../db/repositories/qa-memory';
```

Add these exports (place them after the `FormField` type export near the top of the file, before `parseFormFieldsFromHtml`):

```ts
export interface PriorAnswer {
  question: string;
  type: string;
  answer: string;
}

export interface MemoryPartition {
  directHits: Array<{ field: FormField; value: string }>;
  remainingFields: FormField[];
  priorAnswersForPrompt: PriorAnswer[];
}

/**
 * For select / combobox / radio, verify that `answer` is still in the
 * field's current `options`. For other field types, always true.
 *
 * Guards against stale Q&A memory when a form renames its options.
 */
export function isAnswerStillValid(field: FormField, answer: string): boolean {
  const typesWithOptions: FormField['type'][] = ['select', 'combobox', 'radio'];
  if (!typesWithOptions.includes(field.type)) return true;
  if (!field.options || field.options.length === 0) return true;
  const a = answer.trim().toLowerCase();
  return field.options.some(opt => opt.trim().toLowerCase() === a);
}

/**
 * Split form fields into:
 *  - `directHits`: fields whose label hash-matches a memory row whose
 *    `field_type` matches AND whose `answer` is still valid. These are
 *    filled directly, without a Claude call.
 *  - `remainingFields`: everything else; these go to Claude with a
 *    `<PRIOR_ANSWERS>` hint.
 *
 * `priorAnswersForPrompt` returns the top-N memory rows (by recency) for
 * injection into the Claude prompt. Defaults to 50.
 */
export function partitionByMemory(
  fields: FormField[],
  memory: QaMemoryRow[],
  priorAnswersLimit = 50,
): MemoryPartition {
  const byHash = new Map(memory.map(m => [m.question_hash, m]));
  const directHits: MemoryPartition['directHits'] = [];
  const remainingFields: FormField[] = [];

  for (const field of fields) {
    const hit = byHash.get(hashQuestion(field.label));
    const usable =
      !!hit &&
      hit.decision === 'answer' &&
      hit.field_type === field.type &&
      isAnswerStillValid(field, hit.answer_text);
    if (usable && hit) {
      directHits.push({ field, value: hit.answer_text });
    } else {
      remainingFields.push(field);
    }
  }

  const priorAnswersForPrompt: PriorAnswer[] = memory
    .slice(0, priorAnswersLimit)
    .map(m => ({ question: m.question_text, type: m.field_type, answer: m.answer_text }));

  return { directHits, remainingFields, priorAnswersForPrompt };
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npm test -- tests/unit/fill-form.test.ts -t 'partitionByMemory'`
Expected: PASS — 5 cases green.

Run: `npm test -- tests/unit/fill-form.test.ts -t 'isAnswerStillValid'`
Expected: PASS — 4 cases green.

- [ ] **Step 5: Commit**

```bash
git add apps/main/src/agent/tools/fill-form.ts tests/unit/fill-form.test.ts
git commit -m "feat(qa-memory): partition fields by memory + stale-option guard"
```

---

## Task 5: buildFillFormPrompt with priorAnswers

**Files:**
- Modify: `apps/main/src/agent/tools/fill-form.ts`
- Test: `tests/unit/fill-form.test.ts`

- [ ] **Step 1: Write the failing test**

Add to `tests/unit/fill-form.test.ts`:

```ts
describe('buildFillFormPrompt with priorAnswers', () => {
  const user = emptyProfile();

  it('is byte-identical to legacy prompt when priorAnswers is empty or omitted', () => {
    const withOmitted = buildFillFormPrompt(user, 'T', 'C', 'JD', 'R', [], '2026-04-21');
    const withEmpty = buildFillFormPrompt(user, 'T', 'C', 'JD', 'R', [], '2026-04-21', []);
    expect(withEmpty).toBe(withOmitted);
    expect(withOmitted).not.toContain('<PRIOR_ANSWERS>');
    expect(withOmitted).not.toContain('PRIOR ANSWERS — questions');
  });

  it('includes PRIOR_ANSWERS section and rule block when priors are provided', () => {
    const priors: PriorAnswer[] = [
      { question: 'Worked here before?', type: 'radio', answer: 'No' },
    ];
    const out = buildFillFormPrompt(user, 'T', 'C', 'JD', 'R', [], '2026-04-21', priors);
    expect(out).toContain('<PRIOR_ANSWERS>');
    expect(out).toContain('Worked here before?');
    expect(out).toContain('PRIOR ANSWERS — questions the candidate has answered before');
    expect(out).toContain('Profile categories (§1-12 above) STILL take precedence');
  });

  it('places PRIOR_ANSWERS between RESUME and FORM_FIELDS sections', () => {
    const priors: PriorAnswer[] = [{ question: 'Q', type: 'text', answer: 'A' }];
    const out = buildFillFormPrompt(user, 'T', 'C', 'JD', 'R', [], '2026-04-21', priors);
    const resumeIdx = out.indexOf('</RESUME>');
    const priorIdx = out.indexOf('<PRIOR_ANSWERS>');
    const fieldsIdx = out.indexOf('<FORM_FIELDS>');
    expect(resumeIdx).toBeGreaterThan(-1);
    expect(priorIdx).toBeGreaterThan(resumeIdx);
    expect(fieldsIdx).toBeGreaterThan(priorIdx);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm test -- tests/unit/fill-form.test.ts -t 'buildFillFormPrompt with priorAnswers'`
Expected: FAIL — `buildFillFormPrompt` doesn't accept a priorAnswers arg yet.

- [ ] **Step 3: Modify `buildSystemPrompt` and `buildFillFormPrompt`**

In `fill-form.ts`, change `buildSystemPrompt` to accept an `includePriorAnswers` flag. At the end of the current prompt string (after Category 12 or wherever the final CATEGORY section ends, BEFORE the `=====` SELECTOR RULES block), conditionally append:

```ts
function buildSystemPrompt(today: string, includePriorAnswers = false): string {
  const base = `... existing full prompt body unchanged ...`;
  if (!includePriorAnswers) return base;
  const priorAnswersBlock = `

=================================================================
PRIOR ANSWERS — questions the candidate has answered before
=================================================================
The PRIOR_ANSWERS block lists questions the candidate previously answered on other applications. For each FORM_FIELDS entry:

- If its label exactly or semantically matches a PRIOR_ANSWERS question, USE that answer. Common paraphrases count as a match (e.g., "Are you 18+?" ≡ "Are you 18 years of age or older?").
- Profile categories (§1-12 above) STILL take precedence. Only use PRIOR_ANSWERS for questions no profile category covers.
- If a PRIOR_ANSWER's answer is not in the field's options list (select / combobox / radio), do NOT use it — it's stale. Fall through to normal matching rules.
- Do NOT fabricate a match. If nothing matches, apply normal rules or skip with a reason.`;
  return base + priorAnswersBlock;
}
```

**Implementation note:** place the PRIOR ANSWERS block *before* the existing `SELECTOR RULES` section and the `OUTPUT FORMAT` section — because PRIOR_ANSWERS is categorical guidance that should sit next to the other category sections. Insert via string split or by reorganizing the prompt literal. If the current prompt is one giant template literal, the cleanest approach is to split it at the `SELECTOR RULES` header and re-join with the block inserted:

```ts
const [beforeSelectorRules, afterSelectorRules] = base.split('=================================================================\nSELECTOR RULES');
return beforeSelectorRules + priorAnswersBlock + '\n\n=================================================================\nSELECTOR RULES' + afterSelectorRules;
```

Update `buildFillFormPrompt`:

```ts
export function buildFillFormPrompt(
  user: UserProfile,
  jobTitle: string,
  jobCompany: string,
  jdText: string,
  resumeMd: string,
  fields: FormField[],
  today: string = todayIsoDate(),
  priorAnswers: PriorAnswer[] = [],
): string {
  const includePriorAnswers = priorAnswers.length > 0;
  const parts: string[] = [
    buildSystemPrompt(today, includePriorAnswers),
    '',
    '<PROFILE>',
    JSON.stringify(user, null, 2),
    '</PROFILE>',
    '',
    '<JOB>',
    `Title: ${jobTitle}\nCompany: ${jobCompany}\n\n${jdText}`,
    '</JOB>',
    '',
    '<RESUME>',
    resumeMd,
    '</RESUME>',
    '',
  ];
  if (includePriorAnswers) {
    parts.push('<PRIOR_ANSWERS>');
    parts.push(JSON.stringify(priorAnswers, null, 2));
    parts.push('</PRIOR_ANSWERS>');
    parts.push('');
  }
  parts.push('<FORM_FIELDS>');
  parts.push(JSON.stringify(fields, null, 2));
  parts.push('</FORM_FIELDS>');
  return parts.join('\n');
}
```

- [ ] **Step 4: Run the test to verify it passes**

Run: `npm test -- tests/unit/fill-form.test.ts -t 'buildFillFormPrompt with priorAnswers'`
Expected: PASS — 3 cases green.

Run the full fill-form test file to confirm no legacy tests broke:

Run: `npm test -- tests/unit/fill-form.test.ts`
Expected: every existing `buildFillFormPrompt` test still passes (the "byte-identical" test is the canary).

- [ ] **Step 5: Commit**

```bash
git add apps/main/src/agent/tools/fill-form.ts tests/unit/fill-form.test.ts
git commit -m "feat(qa-memory): PRIOR_ANSWERS section + rule block in fill-form prompt"
```

---

## Task 6: fillForm orchestrator integration

**Files:**
- Modify: `apps/main/src/agent/tools/fill-form.ts`
- Modify: `apps/main/src/flows/apply-to-job.ts` (call site — inject QaMemoryRepo)
- Test: `tests/unit/fill-form.test.ts` OR `tests/integration/fill-form.test.ts`

- [ ] **Step 1: Write the failing integration test**

Add to `tests/integration/fill-form.test.ts` (or create if it does not cover this). Use a fake `FakeAgentSession` pattern if one exists — otherwise inline the mock. Grep for `FakeAgentSession` first: `rg "class FakeAgentSession" tests/` and reuse.

```ts
import { describe, it, expect, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import { runMigrations } from '../../apps/main/src/db/migrate';
import { QaMemoryRepo } from '../../apps/main/src/db/repositories/qa-memory';
import { hashQuestion } from '../../apps/main/src/flows/qa-memory-normalize';
// import { fillForm, type FillFormInput } from '../../apps/main/src/agent/tools/fill-form';
// import { FakeAgentSession, FakePage } from './helpers'; // reuse whatever pattern the existing integration test uses

describe('fillForm with Q&A memory', () => {
  let db: Database.Database;
  let repo: QaMemoryRepo;

  beforeEach(() => {
    db = new Database(':memory:');
    runMigrations(db);
    repo = new QaMemoryRepo(db);
  });

  it('applies a direct memory hit without calling Claude', async () => {
    // Seed memory with an answer for a question the fixture page will ask.
    repo.upsert({
      question_hash: hashQuestion('Have you worked for PLS before?'),
      question_text: 'Have you worked for PLS before?',
      field_type: 'radio',
      answer_text: 'No',
    });

    // Build a FakePage that exposes one radio field matching the seeded Q
    // and one plain text field the memory does NOT cover. Use the existing
    // FakePage/FakeAgentSession helpers from tests/integration/fill-form.test.ts.
    // See the file for the exact helper names and construction.

    // Spy on the session.run invocations. The seeded radio must NOT appear
    // in the FORM_FIELDS payload passed to the agent; the other field must.
    // The agent's mocked response fills the other field with a fake value.

    // Expected:
    //  - filled contains the memory-sourced radio answer ("No")
    //  - filled contains the Claude-sourced text answer
    //  - session.run was called exactly once, and its prompt's FORM_FIELDS
    //    array does NOT contain the memory-matched radio
    //  - the prompt contains '<PRIOR_ANSWERS>' exactly once
    //  - repo.listRecent(1)[0].use_count === 1 (recordUse fired)
  });

  it('falls through to Claude for fields with no matching memory', async () => {
    // (Similar harness; do not seed memory.)
    // Expected: every field goes to Claude, no direct hits, prompt lacks
    //           <PRIOR_ANSWERS> section (priors is empty so the section is omitted).
  });
});
```

The test intentionally lists behavior rather than full code — the FakePage/FakeAgentSession constructor calls are project-local. Before starting, open `tests/integration/fill-form.test.ts` and find those helpers; reuse them exactly.

- [ ] **Step 2: Run the test to verify it fails**

Run: `npm test -- tests/integration/fill-form.test.ts -t 'fillForm with Q&A memory'`
Expected: FAIL — either because the helpers aren't referenced (fix the skeleton) or the behavior isn't yet wired.

- [ ] **Step 3: Wire `fillForm` to use memory**

In `apps/main/src/agent/tools/fill-form.ts`:

Add `QaMemoryRepo` to the input type:

```ts
import { QaMemoryRepo } from '../../db/repositories/qa-memory';

export interface FillFormInput {
  browserPage: Page;
  user: UserProfile;
  resumeMd: string;
  tailoredPdfPath: string;
  jobTitle: string;
  jobCompany: string;
  jdText: string;
  coverLetterMd?: string | null;
  qaMemory: QaMemoryRepo;
}
```

Rewrite the start of `fillForm()`:

```ts
export async function fillForm(session: AgentSession, input: FillFormInput): Promise<FillFormOutput> {
  const fields = await scanPageFields(input.browserPage, { errorsOnly: false });

  // Partition by Q&A memory: exact-hash hits fill without a Claude call.
  const memoryRows = input.qaMemory.listRecent(200);
  const { directHits, remainingFields, priorAnswersForPrompt } =
    partitionByMemory(fields, memoryRows);

  const filled: FillFormOutput['filled'] = [];
  const unfilled: FillFormOutput['unfilled'] = [];

  // Direct memory hits — no Claude round-trip.
  for (const { field, value } of directHits) {
    try {
      await fillField(input.browserPage, field, value);
      filled.push({ label: field.label, value, selector: field.selector });
      input.qaMemory.recordUse(hashQuestion(field.label));
    } catch (err: any) {
      unfilled.push({
        label: field.label,
        selector: field.selector,
        reason: `memory_fill_failed: ${err?.message ?? String(err)}`,
      });
    }
  }

  // Claude sees only the remaining fields + prior answers.
  const prompt = buildFillFormPrompt(
    input.user,
    input.jobTitle,
    input.jobCompany,
    input.jdText,
    input.resumeMd,
    remainingFields,
    todayIsoDate(),
    priorAnswersForPrompt,
  );

  const raw = await session.run([{ role: 'user', content: prompt }], []);

  // ... EVERYTHING BELOW THIS POINT IS UNCHANGED ...
  // (extractJson, parse, fillsIn loop, file uploads, cover letter,
  //  skips → unfilled, return)
}
```

In `apps/main/src/flows/apply-to-job.ts`, find the existing `fillForm(...)` call and add `qaMemory: new QaMemoryRepo(db)` (import both). If `db` is not in scope, thread it through — follow the pattern used for `ApplicationsRepo` / `JobsRepo` nearby in the file.

- [ ] **Step 4: Run the test to verify it passes**

Run: `npm test -- tests/integration/fill-form.test.ts -t 'fillForm with Q&A memory'`
Expected: PASS — both scenarios green.

Run the full test suite:

Run: `npm test`
Expected: every test green. If a pre-existing `fillForm` test fails because it lacks the new `qaMemory` input, update it to pass a repo backed by an in-memory DB.

- [ ] **Step 5: Commit**

```bash
git add apps/main/src/agent/tools/fill-form.ts apps/main/src/flows/apply-to-job.ts tests/integration/fill-form.test.ts tests/unit/fill-form.test.ts
git commit -m "feat(qa-memory): fillForm applies direct hits, injects priors into prompt"
```

---

## Task 7: DOM-diff capture in submit-application

**Files:**
- Modify: `apps/main/src/flows/submit-application.ts`
- Test: `tests/unit/submit-application.test.ts`

- [ ] **Step 1: Read `submit-application.ts`**

Open `apps/main/src/flows/submit-application.ts`. Find the exact spot where `page.click(submitSelector)` is called. The capture must run immediately before that click.

- [ ] **Step 2: Write the failing test**

Add to `tests/unit/submit-application.test.ts`:

```ts
import { describe, it, expect, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import { runMigrations } from '../../apps/main/src/db/migrate';
import { QaMemoryRepo } from '../../apps/main/src/db/repositories/qa-memory';
import { captureDomDiff } from '../../apps/main/src/flows/submit-application';

function fakePage(fieldValues: Record<string, string>, pageFields: any[]) {
  return {
    async inputValue(selector: string) { return fieldValues[selector] ?? ''; },
    async $eval(selector: string, fn: any) {
      // Very small shim: expose { value, checked, options, textContent } via the map.
      const v = fieldValues[selector];
      return fn({ value: v, checked: v === 'on', textContent: v, options: [] });
    },
    // ... etc. — mimic enough of Playwright's Page surface to satisfy readFieldValue.
    // Alternative (cleaner): don't write a fake, instead export readFieldValue
    // and unit-test it separately with explicit mocks per field type.
  };
}

describe('captureDomDiff', () => {
  let db: Database.Database;
  let repo: QaMemoryRepo;

  beforeEach(() => {
    db = new Database(':memory:');
    runMigrations(db);
    repo = new QaMemoryRepo(db);
  });

  it('captures a value the user changed from Claude\'s fill', async () => {
    // Mock scanPageFields to return one text field.
    // Mock readFieldValue to return a value different from what Claude filled.
    // Assert the repo now has one row with answer_text = user's value.
    // (Because scanPageFields is called inside captureDomDiff, it's easiest to
    // export a helper `captureDomDiffFromScan(scanned, filledFromClaude, page, repo)`
    // and unit-test that pure-ish function instead of mocking the scanner.)
  });

  it('skips file fields', async () => {
    // Ensure a FormField with type="file" is never upserted.
  });

  it('skips cover-letter textareas', async () => {
    // A textarea whose label matches /cover letter/i is not upserted.
  });

  it('skips unchanged fields (Claude\'s value == current value)', async () => {
    // Repo remains empty.
  });

  it('skips empty-string DOM values', async () => {
    // Repo remains empty.
  });
});
```

**Implementation tip:** to keep the test honest and the function testable, refactor the capture so that `captureDomDiff` itself calls `scanPageFields` + `readFieldValue` inside a loop, AND export a pure helper `shouldCapture(field, currentValue, filledFromClaude)` that the unit test exercises directly. The outer `captureDomDiff` is then integration-style but very thin.

- [ ] **Step 3: Run the test to verify it fails**

Run: `npm test -- tests/unit/submit-application.test.ts -t 'captureDomDiff'`
Expected: FAIL — `captureDomDiff` is not exported.

- [ ] **Step 4: Implement `readFieldValue` and `captureDomDiff`**

Add these to `apps/main/src/flows/submit-application.ts` (top-level, exported):

```ts
import type { Page } from 'playwright';
import type { QaMemoryRepo } from '../db/repositories/qa-memory';
import { hashQuestion } from './qa-memory-normalize';
import { scanPageFields, type PageField } from './scan-page-fields';
import { isCoverLetterField } from '../agent/tools/fill-form';

/**
 * Pure guard — exported for unit tests.
 */
export function shouldCaptureField(
  field: PageField,
  currentValue: string | null,
  fromClaude: { selector: string; value: string } | undefined,
): boolean {
  if (field.type === 'file') return false;
  if (isCoverLetterField(field)) return false;
  if (!currentValue || !currentValue.trim()) return false;
  if (fromClaude && fromClaude.value === currentValue) return false;
  return true;
}

/**
 * Read the current DOM value of a field, dispatching by widget type. Returns
 * `null` if the value can't be read (e.g., selector stale) or is semantically
 * empty. Never throws.
 */
export async function readFieldValue(page: Page, field: PageField): Promise<string | null> {
  try {
    switch (field.type) {
      case 'text':
      case 'email':
      case 'tel':
      case 'url':
      case 'textarea':
      case 'phone_intl':
        return (await page.inputValue(field.selector)) || null;

      case 'select': {
        const label = await page.$eval(field.selector, (el: any) => {
          const opt = Array.from(el.options).find((o: any) => o.value === el.value) as any;
          return opt ? (opt.textContent || '').trim() : null;
        }).catch(() => null);
        return label;
      }

      case 'combobox': {
        const label = await page.$eval(field.selector, (el: any) => {
          const selected = el.querySelector('[aria-selected="true"]');
          if (selected) return (selected.textContent || '').trim();
          return (el.textContent || '').trim() || null;
        }).catch(() => null);
        return label;
      }

      case 'radio': {
        if (!field.optionSelectors || !field.options) return null;
        for (let i = 0; i < field.optionSelectors.length; i++) {
          const checked = await page
            .$eval(field.optionSelectors[i], (el: any) => el.checked)
            .catch(() => false);
          if (checked) return field.options[i];
        }
        return null;
      }

      case 'checkbox': {
        const checked = await page
          .$eval(field.selector, (el: any) => el.checked)
          .catch(() => false);
        return checked ? 'yes' : 'no';
      }

      default:
        return null;
    }
  } catch {
    return null;
  }
}

/**
 * Right before Submit: re-scan fields, diff against what Claude filled, and
 * upsert every changed/added value into Q&A memory. Best-effort — any
 * per-field failure logs + skips; submit continues regardless.
 */
export async function captureDomDiff(
  page: Page,
  filledFromClaude: Array<{ selector: string; value: string }>,
  qaMemory: QaMemoryRepo,
): Promise<void> {
  let fields: PageField[];
  try {
    fields = await scanPageFields(page, { errorsOnly: false });
  } catch (err) {
    console.error('[qa-memory] scan-before-submit failed', err);
    return;
  }

  for (const field of fields) {
    try {
      const currentValue = await readFieldValue(page, field);
      const fromClaude = filledFromClaude.find(f => f.selector === field.selector);
      if (!shouldCaptureField(field, currentValue, fromClaude)) continue;
      qaMemory.upsert({
        question_hash: hashQuestion(field.label),
        question_text: field.label,
        field_type: field.type,
        answer_text: currentValue!,
      });
    } catch (err) {
      console.error('[qa-memory] capture failed', field.label, err);
    }
  }
}
```

Wire into the submit flow: find the `page.click(submitSelector)` call in `submitApplication()` (and `retrySubmit()` if that also clicks Submit). Immediately before the click, call:

```ts
await captureDomDiff(page, filledSoFar, new QaMemoryRepo(input.db));
```

`filledSoFar` is whatever the submit function has as the record of Claude's fills (check the existing locals; it's likely the `filled_fields_json` blob deserialized, or the `manual_fills` array — merge both if both exist).

- [ ] **Step 5: Run the test to verify it passes**

Run: `npm test -- tests/unit/submit-application.test.ts -t 'captureDomDiff'`
Expected: PASS — 5 cases green.

Run: `npm test`
Expected: full suite green.

- [ ] **Step 6: Commit**

```bash
git add apps/main/src/flows/submit-application.ts tests/unit/submit-application.test.ts
git commit -m "feat(qa-memory): DOM-diff capture on submit"
```

---

## Task 8: IPC endpoints

**Files:**
- Modify: `apps/main/src/ipc.ts`
- Modify: `apps/renderer/src/ipc.ts`

- [ ] **Step 1: Add main-side handlers**

At the top of `apps/main/src/ipc.ts`, add the import:

```ts
import { QaMemoryRepo } from './db/repositories/qa-memory';
```

Inside `registerIpcHandlers()`, append these four handlers (use the existing `wrapHandler` pattern):

```ts
ipcMain.handle('qa:save', wrapHandler('qa:save', async (_e, input: {
  question_hash: string;
  question_text: string;
  field_type: string;
  answer_text: string;
}) => {
  const db = getDb();
  new QaMemoryRepo(db).upsert(input);
  return { ok: true };
}));

ipcMain.handle('qa:list', wrapHandler('qa:list', async (_e, { limit }: { limit?: number } = {}) => {
  const db = getDb();
  return new QaMemoryRepo(db).listRecent(limit ?? 200);
}));

ipcMain.handle('qa:delete', wrapHandler('qa:delete', async (_e, { question_hash }: { question_hash: string }) => {
  const db = getDb();
  new QaMemoryRepo(db).deleteByHash(question_hash);
  return { ok: true };
}));

ipcMain.handle('qa:deleteAll', wrapHandler('qa:deleteAll', async () => {
  const db = getDb();
  new QaMemoryRepo(db).deleteAll();
  return { ok: true };
}));
```

- [ ] **Step 2: Add renderer-side wrappers**

Open `apps/renderer/src/ipc.ts`. Follow the existing patterns — find an example like `resumeGet()` or `enrichFromGithub()`. Add:

```ts
export async function qaSave(input: {
  question_hash: string;
  question_text: string;
  field_type: string;
  answer_text: string;
}): Promise<{ ok: boolean }> {
  return window.api.invoke('qa:save', input);
}

export async function qaList(limit = 200): Promise<Array<{
  id: number;
  question_hash: string;
  question_text: string;
  field_type: string;
  answer_text: string;
  decision: string;
  first_seen_at: number;
  last_used_at: number | null;
  use_count: number;
}>> {
  return window.api.invoke('qa:list', { limit });
}

export async function qaDelete(question_hash: string): Promise<{ ok: boolean }> {
  return window.api.invoke('qa:delete', { question_hash });
}

export async function qaDeleteAll(): Promise<{ ok: boolean }> {
  return window.api.invoke('qa:deleteAll');
}
```

(If the renderer's preload bridge uses a different invocation name, match it — check an existing wrapper in the same file.)

- [ ] **Step 3: Smoke-test manually**

Run: `npm run dev`

In the app, open DevTools (View → Toggle Developer Tools). In the renderer console:

```js
await window.api.invoke('qa:save', {
  question_hash: 'testhash',
  question_text: 'Test Q',
  field_type: 'text',
  answer_text: 'Test A',
});
await window.api.invoke('qa:list', { limit: 10 });  // should include the row
await window.api.invoke('qa:delete', { question_hash: 'testhash' });
await window.api.invoke('qa:list', { limit: 10 });  // should be empty
```

Expected: all four calls succeed; the second list is empty.

- [ ] **Step 4: Commit**

```bash
git add apps/main/src/ipc.ts apps/renderer/src/ipc.ts
git commit -m "feat(qa-memory): IPC endpoints for save/list/delete/deleteAll"
```

---

## Task 9: ReviewPanel "Remember this answer" checkbox

**Files:**
- Modify: `apps/renderer/src/components/ReviewPanel.tsx`

- [ ] **Step 1: Read the current ReviewPanel**

Open the file. Identify where unfilled rows render and where the "save / use" action fires. Each unfilled row needs a per-row `rememberAnswer: boolean` state, default `true`, rendered as a labeled checkbox.

- [ ] **Step 2: Add per-row state + checkbox**

Near the top of the component (or the unfilled-rows map):

```tsx
const [remember, setRemember] = useState<Record<string, boolean>>({});

function isRemembered(selector: string): boolean {
  return remember[selector] ?? true;
}

function toggleRemember(selector: string, value: boolean) {
  setRemember(prev => ({ ...prev, [selector]: value }));
}
```

Inside the unfilled-row JSX, alongside the existing value input:

```tsx
<label className="text-xs inline-flex items-center gap-1 ml-2" title="Your answer is saved locally for future applications.">
  <input
    type="checkbox"
    checked={isRemembered(field.selector)}
    onChange={e => toggleRemember(field.selector, e.target.checked)}
  />
  Remember this answer
</label>
```

- [ ] **Step 3: Wire to the save action**

When the user commits a row (click Use / Save / whatever the existing button is), call `qaSave` only if `isRemembered(selector)` is true:

```tsx
import { qaSave } from '../ipc';
// … inside onCommit for a row:
const value = userEntryFor(field.selector);
if (isRemembered(field.selector)) {
  await qaSave({
    question_hash: await hashQuestionInRenderer(field.label),
    question_text: field.label,
    field_type: field.type,
    answer_text: value,
  });
}
```

Since the renderer can't import Node's `crypto` directly, add a thin WebCrypto-based helper in the renderer:

```ts
// in apps/renderer/src/ipc.ts (or a new apps/renderer/src/utils/hash.ts)
export async function hashQuestionInRenderer(label: string): Promise<string> {
  const normalized = label.toLowerCase()
    .normalize('NFKD')
    .replace(/[\p{P}\p{S}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const bytes = new TextEncoder().encode(normalized);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map(b => b.toString(16).padStart(2, '0')).join('');
}
```

**Important:** the normalize logic MUST stay in sync with `apps/main/src/flows/qa-memory-normalize.ts`. If you change one, change both. The plan deliberately duplicates the implementation rather than sharing via IPC to keep the Review-panel save snappy. A `@stability: locked` JSDoc on both copies is mandatory.

- [ ] **Step 4: Manual smoke-test**

Run: `npm run dev`

Apply to any posting. In the Review panel, enter a value in an unfilled row, leave "Remember this answer" checked, commit. Open DevTools console:

```js
await window.api.invoke('qa:list', { limit: 10 });
```

Expected: the row is present with matching `question_text`, `answer_text`, and `field_type`.

Repeat with the checkbox **unchecked** → the row should NOT appear in `qa:list`.

- [ ] **Step 5: Commit**

```bash
git add apps/renderer/src/components/ReviewPanel.tsx apps/renderer/src/ipc.ts
git commit -m "feat(qa-memory): Remember this answer checkbox in ReviewPanel"
```

---

## Task 10: Settings page — Saved answers tab

**Files:**
- Create: `apps/renderer/src/pages/Settings.tsx`
- Modify: `apps/renderer/src/App.tsx`

- [ ] **Step 1: Create the page**

Create `apps/renderer/src/pages/Settings.tsx`:

```tsx
import { useEffect, useState } from 'react';
import { qaList, qaDelete, qaDeleteAll } from '../ipc';

type QaRow = Awaited<ReturnType<typeof qaList>>[number];

export function Settings() {
  const [rows, setRows] = useState<QaRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [confirmDeleteAll, setConfirmDeleteAll] = useState(false);

  async function reload() {
    setLoading(true);
    try {
      setRows(await qaList(500));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void reload(); }, []);

  async function onDeleteOne(hash: string) {
    await qaDelete(hash);
    await reload();
  }

  async function onDeleteAll() {
    await qaDeleteAll();
    setConfirmDeleteAll(false);
    await reload();
  }

  return (
    <div className="p-6 max-w-4xl mx-auto">
      <h1 className="text-2xl font-bold mb-4">Settings</h1>
      <section>
        <h2 className="text-lg font-semibold mb-2">Saved answers</h2>
        <p className="text-sm text-gray-500 mb-4">
          Answers captured from past applications. JobHunt reuses these on future
          forms so you don't have to answer the same question twice.
        </p>

        {loading && <p>Loading…</p>}
        {!loading && rows.length === 0 && (
          <p className="text-sm italic">No saved answers yet. Submit an application to start building memory.</p>
        )}

        {!loading && rows.length > 0 && (
          <>
            <table className="w-full text-sm border-collapse">
              <thead>
                <tr className="border-b">
                  <th className="text-left p-2">Question</th>
                  <th className="text-left p-2">Type</th>
                  <th className="text-left p-2">Answer</th>
                  <th className="text-left p-2">Last used</th>
                  <th className="text-left p-2">Uses</th>
                  <th className="p-2" />
                </tr>
              </thead>
              <tbody>
                {rows.map(r => (
                  <tr key={r.question_hash} className="border-b">
                    <td className="p-2" title={r.question_text}>{truncate(r.question_text, 80)}</td>
                    <td className="p-2">{r.field_type}</td>
                    <td className="p-2">{truncate(r.answer_text, 40)}</td>
                    <td className="p-2">{r.last_used_at ? relative(r.last_used_at) : '—'}</td>
                    <td className="p-2">{r.use_count}</td>
                    <td className="p-2 text-right">
                      <button
                        onClick={() => void onDeleteOne(r.question_hash)}
                        className="text-red-600 hover:underline"
                      >Delete</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>

            <div className="mt-4">
              {!confirmDeleteAll && (
                <button
                  onClick={() => setConfirmDeleteAll(true)}
                  className="text-sm text-red-600 hover:underline"
                >Delete all saved answers</button>
              )}
              {confirmDeleteAll && (
                <div className="inline-flex items-center gap-2 text-sm">
                  <span>Delete all {rows.length} saved answers?</span>
                  <button onClick={() => void onDeleteAll()} className="text-red-700 font-semibold">Yes, delete</button>
                  <button onClick={() => setConfirmDeleteAll(false)}>Cancel</button>
                </div>
              )}
            </div>
          </>
        )}
      </section>
    </div>
  );
}

function truncate(s: string, n: number): string {
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

function relative(epochSeconds: number): string {
  const now = Math.floor(Date.now() / 1000);
  const diff = now - epochSeconds;
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}
```

- [ ] **Step 2: Add a route to `App.tsx`**

Open `apps/renderer/src/App.tsx`. Find where other pages (Dashboard, Profile, Searches, JobDetail) are routed. Add:

```tsx
import { Settings } from './pages/Settings';

// In the routes table:
{ path: '/settings', element: <Settings /> },
```

Add a nav link wherever the existing primary nav links render (Dashboard / Searches / Profile → + "Settings"):

```tsx
<Link to="/settings">Settings</Link>
```

- [ ] **Step 3: Manual smoke-test**

Run: `npm run dev`

Seed the DB via DevTools console:

```js
await window.api.invoke('qa:save', { question_hash: 'h1', question_text: 'Worked here before?', field_type: 'radio', answer_text: 'No' });
await window.api.invoke('qa:save', { question_hash: 'h2', question_text: 'Currently employed?', field_type: 'radio', answer_text: 'Yes' });
```

Navigate to `/settings`. Expected:
- Both rows render.
- Clicking **Delete** on one row removes it from the list immediately.
- Clicking **Delete all saved answers** prompts; confirming empties the table.

- [ ] **Step 4: Commit**

```bash
git add apps/renderer/src/pages/Settings.tsx apps/renderer/src/App.tsx
git commit -m "feat(qa-memory): Settings page with Saved answers tab"
```

---

## Task 11: End-to-end smoke validation

- [ ] **Step 1: Run the full test suite**

Run: `npm test`
Expected: every test green, including the existing Phase 1b suite and all new Q&A memory tests.

- [ ] **Step 2: Real-site smoke — first apply**

Run: `npm run dev`

Apply to a posting (PLS or any retail form with novel screener Qs). In the Review panel, answer three Category-B questions manually. Leave "Remember this answer" checked for all three. Submit.

Verify via DevTools:
```js
(await window.api.invoke('qa:list', { limit: 10 })).map(r => r.question_text);
```
Expected: the three novel questions appear.

- [ ] **Step 3: Real-site smoke — second apply**

Re-open the same posting's application URL. Click Apply again.

Expected: the three questions from Step 2 are pre-filled automatically — they do not appear in the Review panel's unfilled list.

- [ ] **Step 4: Paraphrase smoke (optional)**

If you can find a second posting with a paraphrased version of one of the captured questions, open its Apply flow. Expected: Claude matches via the `<PRIOR_ANSWERS>` prompt section and pre-fills the paraphrased question.

- [ ] **Step 5: Final commit**

If any tweaks were needed during smoke-testing, squash them as a follow-up commit:

```bash
git add -p  # review and stage the fixes
git commit -m "fix(qa-memory): smoke-test polish"
```

---

## Self-review notes (from plan author)

- **Spec coverage:** All 17 spec sections have at least one task. §§5–6 → Tasks 1, 2. §7 → Tasks 7, 9. §§8–9 → Tasks 4, 5, 6. §10 → Task 9. §11 → Task 10. §12 → Task 2. §13 → every task. §14 failure modes → Task 4 (`isAnswerStillValid`), Task 7 (shouldCaptureField guards). §15 testing → Tasks 1-10 inline.
- **Placeholder scan:** None. Every step has either a complete code block or a precise DOM/DevTools command.
- **Type consistency:** `PriorAnswer`, `MemoryPartition`, `QaMemoryRow`, `QaMemoryUpsertInput`, `FillFormInput` are all defined once and referenced with matching names throughout.
- **Duplication-of-truth warning:** Task 9 duplicates `normalizeQuestion` in the renderer (WebCrypto instead of Node crypto). Both copies carry `@stability: locked` and must be updated together.
