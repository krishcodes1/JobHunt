import { test, expect } from '@playwright/test';
import Database from 'better-sqlite3';
import { runMigrations } from '../../apps/main/src/db/migrate';
import { applyToJob } from '../../apps/main/src/flows/apply-to-job';
import { FakeAgentSession } from '../../apps/main/src/agent/session';
import { ResumesRepo } from '../../apps/main/src/db/repositories/resumes';
import { closeAll } from '../../apps/main/src/browser/runner';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test.afterAll(async () => { await closeAll(); });

test('apply-to-job E2E against local fixture', async () => {
  process.env.JOBHUNT_HEADLESS = '1';

  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  runMigrations(db);
  db.prepare(`INSERT INTO users (id, name, email) VALUES (1, 'Test', 't@t')`).run();

  const baseMd = fs.readFileSync(path.join(__dirname, '../../fixtures/base-resume.md'), 'utf8');
  const skillsMd = fs.readFileSync(path.join(__dirname, '../../fixtures/all-skills.md'), 'utf8');
  new ResumesRepo(db).save(1, baseMd, skillsMd);

  // Script a tailored resume that won't trip the fabrication guard. Every
  // capitalized token in `tailored_md` must appear in baseMd or skillsMd (or
  // STOPWORDS). The plan's `Backend-focused CS senior` replacement would flag
  // `Backend` (the current tokenizer splits on `-`, yielding the uppercase
  // `Backend` which is not in either fixture) and `CS` (also not present).
  // Swapping `student` -> `senior` keeps every tokenized capitalized word within
  // the known set (`Senior` already appears in baseMd) while still proving the
  // scripted text flows through tailoring and PDF rendering.
  const scriptedTailored = JSON.stringify({
    tailored_md: baseMd.replace('Computer Science student', 'Computer Science senior'),
  });
  const session = new FakeAgentSession(scriptedTailored);

  const fixtureUrl = 'file://' + path.resolve(__dirname, '../../fixtures/greenhouse-job-page.html');
  const pdfDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jobhunt-test-'));

  const res = await applyToJob({ db, session, user_id: 1, url: fixtureUrl, pdfDir });

  expect(res.application_id).toBeGreaterThan(0);
  expect(fs.existsSync(res.pdf_path)).toBe(true);
  expect(res.fabrication_flags).toEqual([]);
});
