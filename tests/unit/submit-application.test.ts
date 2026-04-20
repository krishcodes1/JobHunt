import { describe, it, expect, beforeEach } from 'vitest';
import Database from 'better-sqlite3';
import { runMigrations } from '../../apps/main/src/db/migrate';
import {
  submitApplication,
  retrySubmit,
  _getValidationRetries,
  _resetValidationRetries,
  MAX_VALIDATION_RETRIES,
} from '../../apps/main/src/flows/submit-application';
import { registerPending, _size as _pendingSize, closeAllPending } from '../../apps/main/src/browser/pending';
import { FakeAgentSession } from '../../apps/main/src/agent/session';
import { JobsRepo } from '../../apps/main/src/db/repositories/jobs';
import { ApplicationsRepo } from '../../apps/main/src/db/repositories/applications';

/**
 * FakePage implements only the bits of Playwright's Page that
 * submit-application uses. Behaviour is fully scripted via the `script` arg:
 *
 *   script = {
 *     urlAfter: 'https://…',
 *     title: '…',
 *     validationErrors: [{label, selector, errorMessage, type}],  // what extractValidationErrors returns
 *     bodyText: '…',
 *     selectorWorks: true | false,
 *   }
 *
 * Closed? `closed` flips to true on close(). Multiple click cycles can be
 * staged by providing an array of `scripts[]` and a `scriptIndex` counter.
 */
interface ScriptedPageState {
  urlAfter: string;
  title: string;
  validationErrors: Array<{ label: string; selector: string; errorMessage: string; type: string }>;
  bodyText: string;
  selectorWorks: boolean;
}

function makeFakePage(scripts: ScriptedPageState[]) {
  let idx = 0;
  const state = {
    closed: false,
    clicks: 0,
    fills: [] as Array<{ selector: string; value: string }>,
    selects: [] as Array<{ selector: string; value: string }>,
    screenshots: 0,
    /** Every `page.locator(sel).first().click()` pushes here, in order. */
    locatorClicks: [] as string[],
    /** Every `page.check(sel)` pushes here. */
    checks: [] as string[],
    /** Most recent [role="option"] labels returned from $$eval. */
    optionLabels: [] as string[],
    /** Every keyboard.press call. */
    keys: [] as string[],
  };
  const currentScript = () => scripts[Math.min(idx, scripts.length - 1)];

  // Chainable locator that records click targets + filter chains for assertions.
  const makeLocator = (sel: string, filterTexts: string[] = []) => ({
    first: () => makeLocator(sel, filterTexts),
    filter: (o: any) => {
      const has = o?.hasText;
      const label = typeof has === 'string' ? has : (has?.source ?? String(has ?? ''));
      return makeLocator(sel, [...filterTexts, label]);
    },
    count: async () => 1,
    getAttribute: async (_name: string) => 'false',
    click: async (_o?: any) => {
      state.locatorClicks.push(filterTexts.length > 0 ? `${sel}::${filterTexts.join('|')}` : sel);
    },
    elementHandle: async () => (currentScript().selectorWorks ? { id: 'x' } : null),
  });

  const page: any = {
    url: () => currentScript().urlAfter,
    title: async () => currentScript().title,
    content: async () => '',
    close: async () => { state.closed = true; },
    fill: async (selector: string, value: string) => { state.fills.push({ selector, value }); },
    check: async (selector: string) => { state.checks.push(selector); },
    selectOption: async (selector: string, opt: any) => {
      const value = typeof opt === 'string' ? opt : (opt?.label ?? opt?.value ?? '');
      state.selects.push({ selector, value });
    },
    click: async (_sel: string) => {
      state.clicks += 1;
      idx = Math.min(idx + 1, scripts.length - 1);
    },
    waitForNavigation: (_o?: any) => Promise.resolve(null),
    waitForLoadState: async (_o: any) => undefined,
    waitForSelector: async (_sel: string, _o?: any) => ({ /* handle */ }),
    screenshot: async (_o: any) => {
      state.screenshots += 1;
      return Buffer.from([]);
    },
    keyboard: {
      press: async (k: string) => { state.keys.push(k); },
    },
    locator: (sel: string) => makeLocator(sel),
    $$eval: async (_sel: string, _fn: any) => state.optionLabels,
    evaluate: async (fn: any, _arg?: any) => {
      // Disambiguate the three callers by inspecting the function source.
      const src = typeof fn === 'function' ? fn.toString() : '';
      if (/innerText/.test(src)) return currentScript().bodyText;
      if (/querySelector\(sel\)\?\.tagName/.test(src)) {
        // applyFills probing for <select>. Tell it it's a text input so it
        // uses page.fill, not page.selectOption.
        return 'input';
      }
      // Else: extractValidationErrors' in-page scanner. Return scripted list.
      return currentScript().validationErrors;
    },
  };
  return { page, state };
}

/**
 * Build a DB fixture with a job + application row ready to be submitted.
 */
function makeDb(): { db: Database.Database; application_id: number; job_id: number } {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  runMigrations(db);
  db.prepare("INSERT INTO users (id, name, email) VALUES (1, 'T', 't@t')").run();
  const resume_id = Number(db.prepare(
    "INSERT INTO resume_versions (user_id, base_md) VALUES (1, '')"
  ).run().lastInsertRowid);
  const job_id = new JobsRepo(db).insert({ user_id: 1, url: 'https://example.com/apply', source: 'paste' });
  const application_id = new ApplicationsRepo(db).insert({
    job_id,
    resume_version_id: resume_id,
    tailored_md: '',
    tailored_pdf_path: '',
    mode: 'review',
  });
  return { db, application_id, job_id };
}

describe('submitApplication — URL heuristic shortcut', () => {
  beforeEach(async () => {
    await closeAllPending();
    _resetValidationRetries();
  });

  it('marks success without calling the agent when URL matches /confirmation', async () => {
    const { db, application_id, job_id } = makeDb();
    const { page, state } = makeFakePage([{
      urlAfter: 'https://job-boards.greenhouse.io/plscareers/jobs/4456198008/confirmation',
      title: 'Thanks',
      validationErrors: [],
      bodyText: '',
      selectorWorks: true,
    }]);
    registerPending(application_id, { page, submitSelector: '#submit' });
    // Agent session that throws if called — proves the URL path bypassed it.
    const session = { run: async () => { throw new Error('agent should not be called'); } } as any;
    const res = await submitApplication({ db, application_id, session });
    expect(res.status).toBe('success');
    expect(res.confidence).toBe(1);
    expect(state.closed).toBe(true);
    const job = new JobsRepo(db).getById(job_id);
    expect(job?.status).toBe('submitted');
  });
});

describe('submitApplication — validation recovery loop', () => {
  beforeEach(async () => {
    await closeAllPending();
    _resetValidationRetries();
  });

  it('detects validation errors, keeps page alive, emits needs_validation_fix', async () => {
    const { db, application_id } = makeDb();
    const { page } = makeFakePage([{
      urlAfter: 'https://example.com/apply',
      title: 'Apply',
      validationErrors: [
        { label: 'Email', selector: '#email', errorMessage: 'Required', type: 'email' },
        { label: 'Why?', selector: '#why', errorMessage: 'Please answer', type: 'textarea' },
      ],
      bodyText: 'Please fix the errors',
      selectorWorks: true,
    }]);
    registerPending(application_id, { page, submitSelector: '#submit' });
    const session = new FakeAgentSession(JSON.stringify({ status: 'failure', confidence: 0.9, evidence: 'Errors' }));

    const res = await submitApplication({ db, application_id, session });
    expect(res.status).toBe('needs_validation_fix');
    expect(res.problem_fields?.length).toBe(2);
    expect(res.retry_count).toBe(1);
    expect(_getValidationRetries(application_id)).toBe(1);
    // Page must be re-registered so retrySubmit can find it.
    expect(_pendingSize()).toBe(1);
    // Outcome JSON should carry the status + fields for ReviewPanel restore.
    const parsed = JSON.parse(res.outcome);
    expect(parsed.status).toBe('needs_validation_fix');
    expect(parsed.problem_fields.length).toBe(2);
  });

  it('retrySubmit applies fills and re-verifies, marks success on confirmation URL', async () => {
    const { db, application_id, job_id } = makeDb();
    const { page, state } = makeFakePage([
      // First scripted state — returned before any click is issued.
      { urlAfter: 'https://example.com/apply', title: 'Apply',
        validationErrors: [{ label: 'Email', selector: '#email', errorMessage: 'Required', type: 'email' }],
        bodyText: '', selectorWorks: true },
      // After click, the page moves to /confirmation
      { urlAfter: 'https://example.com/jobs/1/confirmation', title: 'Thanks',
        validationErrors: [], bodyText: 'Thanks!', selectorWorks: true },
    ]);
    registerPending(application_id, { page, submitSelector: '#submit' });
    const session = { run: async () => { throw new Error('agent should not be called'); } } as any;

    const res = await retrySubmit({
      db,
      application_id,
      fills: [{ selector: '#email', value: 'kris@example.com' }],
      session,
    });
    expect(res.status).toBe('success');
    expect(state.fills).toContainEqual({ selector: '#email', value: 'kris@example.com' });
    expect(state.clicks).toBe(1);
    expect(state.closed).toBe(true);
    const job = new JobsRepo(db).getById(job_id);
    expect(job?.status).toBe('submitted');
    expect(_getValidationRetries(application_id)).toBe(0);
  });

  it('bumps retry counter on each re-attempt; gives up at MAX_VALIDATION_RETRIES', async () => {
    const { db, application_id } = makeDb();
    const stuckErrors = [{ label: 'Email', selector: '#email', errorMessage: 'Required', type: 'email' }];
    // Every attempt yields the same validation error. The same page/state is
    // used for every retry — we just re-register after each needs_validation_fix.
    const makeStuckPage = () => makeFakePage([{
      urlAfter: 'https://example.com/apply',
      title: 'Apply',
      validationErrors: stuckErrors,
      bodyText: '',
      selectorWorks: true,
    }]);

    // Attempt 1 (initial submit) → needs_validation_fix, retry=1
    const { page: page1 } = makeStuckPage();
    registerPending(application_id, { page: page1, submitSelector: '#submit' });
    const session = new FakeAgentSession(JSON.stringify({ status: 'failure', confidence: 0.9, evidence: 'x' }));
    let res = await submitApplication({ db, application_id, session });
    expect(res.status).toBe('needs_validation_fix');
    expect(res.retry_count).toBe(1);

    // Attempt 2 → needs_validation_fix, retry=2
    res = await retrySubmit({ db, application_id, fills: [], session });
    expect(res.status).toBe('needs_validation_fix');
    expect(res.retry_count).toBe(2);

    // Attempt 3 → needs_validation_fix, retry=3
    res = await retrySubmit({ db, application_id, fills: [], session });
    expect(res.status).toBe('needs_validation_fix');
    expect(res.retry_count).toBe(3);

    // Attempt 4 → exhausted
    res = await retrySubmit({ db, application_id, fills: [], session });
    expect(res.status).toBe('exhausted');
    expect(res.retry_count).toBe(MAX_VALIDATION_RETRIES);
    expect(_getValidationRetries(application_id)).toBe(0);
    // Page should be closed now.
    expect(_pendingSize()).toBe(0);
  });

  it('retrySubmit throws a helpful error when the pending page is missing', async () => {
    const { db, application_id } = makeDb();
    await expect(retrySubmit({ db, application_id, fills: [], session: undefined })).rejects.toThrow(/kept-alive page/i);
  });
});

describe('retrySubmit — combobox + radio dispatch', () => {
  beforeEach(async () => {
    await closeAllPending();
    _resetValidationRetries();
  });

  it('combobox fill: clicks the opener, then clicks the matching option', async () => {
    const { db, application_id, job_id } = makeDb();
    const { page, state } = makeFakePage([
      // Pre-click state (never actually read because retrySubmit doesn't
      // extract-errors before its click — but kept for API shape).
      { urlAfter: 'https://example.com/apply', title: 'Apply',
        validationErrors: [], bodyText: '', selectorWorks: true },
      // After click → confirmation URL.
      { urlAfter: 'https://example.com/jobs/1/confirmation', title: 'Thanks',
        validationErrors: [], bodyText: 'Thanks!', selectorWorks: true },
    ]);
    registerPending(application_id, { page, submitSelector: '#submit' });
    const session = { run: async () => { throw new Error('agent should not be called'); } } as any;

    const field = {
      label: 'Will you require sponsorship?',
      selector: '[name="sponsor_needed"]',
      errorMessage: 'Please select an option',
      type: 'combobox' as const,
      options: ['Yes', 'No'],
      comboboxOpener: '#react-select-2-input',
    };
    const res = await retrySubmit({
      db,
      application_id,
      fills: [{ selector: '[name="sponsor_needed"]', value: 'No', field }],
      session,
    });

    expect(res.status).toBe('success');
    // The first locator click is the opener (#react-select-2-input).
    expect(state.locatorClicks[0]).toBe('#react-select-2-input');
    // Subsequent locator click targets the `[role="option"]` filtered by the
    // chosen value. Multiple filter attempts are recorded (exact, substring,
    // case-insensitive) — the first that found a match wins and only one
    // actual click follows the opener. Verify by presence of "No" in the
    // filter chain of the second recorded click.
    expect(state.locatorClicks.length).toBeGreaterThanOrEqual(2);
    expect(state.locatorClicks.slice(1).some(c => c.includes('No'))).toBe(true);
    const job = new JobsRepo(db).getById(job_id);
    expect(job?.status).toBe('submitted');
  });

  it('radio fill: checks the specific per-option selector matching the chosen label', async () => {
    const { db, application_id, job_id } = makeDb();
    const { page, state } = makeFakePage([
      { urlAfter: 'https://example.com/apply', title: 'Apply',
        validationErrors: [], bodyText: '', selectorWorks: true },
      { urlAfter: 'https://example.com/jobs/1/confirmation', title: 'Thanks',
        validationErrors: [], bodyText: 'Thanks!', selectorWorks: true },
    ]);
    registerPending(application_id, { page, submitSelector: '#submit' });
    const session = { run: async () => { throw new Error('agent should not be called'); } } as any;

    const field = {
      label: 'Legally authorized to work?',
      selector: '[name="work_auth"]',
      errorMessage: 'This field is required',
      type: 'radio' as const,
      options: ['Yes', 'No'],
      optionSelectors: [
        'input[type="radio"][name="work_auth"][value="yes"]',
        'input[type="radio"][name="work_auth"][value="no"]',
      ],
    };
    const res = await retrySubmit({
      db,
      application_id,
      fills: [{ selector: '[name="work_auth"]', value: 'Yes', field }],
      session,
    });
    expect(res.status).toBe('success');
    // applyFills → fillRadio → page.check(optionSelectors[0]) because "Yes" is index 0.
    expect(state.checks).toContain('input[type="radio"][name="work_auth"][value="yes"]');
    // And it did NOT check the other radio.
    expect(state.checks).not.toContain('input[type="radio"][name="work_auth"][value="no"]');
    const job = new JobsRepo(db).getById(job_id);
    expect(job?.status).toBe('submitted');
  });

  it('legacy text fill (no `field`) still uses page.fill', async () => {
    const { db, application_id } = makeDb();
    const { page, state } = makeFakePage([
      { urlAfter: 'https://example.com/apply', title: 'Apply',
        validationErrors: [], bodyText: '', selectorWorks: true },
      { urlAfter: 'https://example.com/jobs/1/confirmation', title: 'Thanks',
        validationErrors: [], bodyText: 'Thanks!', selectorWorks: true },
    ]);
    registerPending(application_id, { page, submitSelector: '#submit' });
    const session = { run: async () => { throw new Error('agent should not be called'); } } as any;

    await retrySubmit({
      db,
      application_id,
      fills: [{ selector: '#email', value: 'kris@example.com' }],
      session,
    });
    expect(state.fills).toContainEqual({ selector: '#email', value: 'kris@example.com' });
    expect(state.checks).toEqual([]);
    expect(state.locatorClicks).toEqual([]);
  });
});
