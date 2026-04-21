import type { Database } from 'better-sqlite3';
import type { Page } from 'playwright';
import path from 'node:path';
import fsp from 'node:fs/promises';
import { takePending, registerPending } from '../browser/pending';
import { findWorkingSelector, SUBMIT_BUTTON_FALLBACKS } from '../browser/selectors';
import { ApplicationsRepo } from '../db/repositories/applications';
import { JobsRepo } from '../db/repositories/jobs';
import type { AgentSession } from '../agent/session';
import { verifySubmission, isConfirmationUrl, type SubmissionStatus } from '../agent/tools/verify-submission';
import { extractValidationErrors, type ValidationErrorField } from './validation-errors';

/**
 * How many times we're willing to re-submit on behalf of the user after
 * validation errors are detected. Initial submit + MAX_VALIDATION_RETRIES
 * retries = (MAX_VALIDATION_RETRIES + 1) total submit clicks.
 */
export const MAX_VALIDATION_RETRIES = 3;

/** Final, user-visible result statuses we can return. */
export type SubmitResultStatus =
  | SubmissionStatus                // 'success' | 'failure' | 'uncertain'
  | 'needs_validation_fix'          // validation errors detected, awaiting user input
  | 'exhausted';                    // retry limit hit, user should take over

/**
 * Standard happy-path result shape, matched to the existing renderer
 * expectations.
 */
export interface SubmitResult {
  ok: true;
  outcome: string;
  status: SubmitResultStatus;
  confidence: number;
  evidence: string;
  post_submit_url: string;
  post_submit_title: string;
  post_submit_screenshot?: string;
  /** Populated when status is 'needs_validation_fix'. */
  problem_fields?: ValidationErrorField[];
  /** Populated when status is 'needs_validation_fix' or 'exhausted'. */
  retry_count?: number;
}

/**
 * Write-side fill payload. `field` is optional and only needed for combobox /
 * radio fields where `page.fill` can't be used — retrySubmit consults the
 * field type to pick the right Playwright primitive (click opener + option
 * for combobox, click the specific radio for radio, etc). Plain text fills
 * omit `field` and get the original `page.fill` path.
 */
export interface FillPayload {
  selector: string;
  value: string;
  field?: ValidationErrorField;
}

export interface SubmitInput {
  db: Database;
  application_id: number;
  manual_fills?: FillPayload[];
  /** Optional agent session for post-submit verification. If omitted, status is "uncertain". */
  session?: AgentSession;
}

export interface RetrySubmitInput {
  db: Database;
  application_id: number;
  fills: FillPayload[];
  session?: AgentSession;
}

/**
 * Per-application retry counter. Incremented each time we emit
 * `needs_validation_fix` for that application. Cleared on final outcome
 * (success / failure / exhausted / page close).
 */
const validationRetries: Map<number, number> = new Map();

/** Test-only: inspect/reset. */
export function _getValidationRetries(appId: number): number {
  return validationRetries.get(appId) ?? 0;
}
export function _resetValidationRetries(appId?: number): void {
  if (appId === undefined) validationRetries.clear();
  else validationRetries.delete(appId);
}

/** Same Electron-or-tmpdir helper used elsewhere. */
function userDataDir(): string {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const electron = require('electron');
    if (electron?.app?.getPath) return electron.app.getPath('userData');
  } catch { /* not in Electron */ }
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  return require('node:os').tmpdir();
}

function emitProgress(appId: number, jobId: number, stage: string, message: string, extras?: Record<string, unknown>): void {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { BrowserWindow } = require('electron');
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.send('apply:progress', {
        job_id: jobId,
        application_id: appId,
        stage,
        message,
        ...(extras ?? {}),
      });
    }
  } catch { /* not in Electron runtime (e.g., tests) */ }
}

function hostnameOf(url: string): string {
  try { return new URL(url).hostname; } catch { return url; }
}

/**
 * Build the outcome JSON we persist to `applications.outcome`. This shape is
 * the single source of truth for the ReviewPanel renderer.
 */
function buildOutcome(params: {
  status: SubmitResultStatus;
  confidence: number;
  evidence: string;
  post_submit_url: string;
  post_submit_title: string;
  post_submit_screenshot: string | null;
  problem_fields?: ValidationErrorField[];
  retry_count?: number;
}): string {
  return JSON.stringify({
    status: params.status,
    confidence: params.confidence,
    evidence: params.evidence,
    post_submit_url: params.post_submit_url,
    post_submit_title: params.post_submit_title,
    post_submit_screenshot: params.post_submit_screenshot,
    problem_fields: params.problem_fields,
    retry_count: params.retry_count,
    submitted_at: new Date().toISOString(),
  });
}

/**
 * Apply any `{selector, value, field?}` fills to the page, silently logging
 * per-selector failures (invalid selector, not-present element, etc.).
 * A bad fill never aborts the batch.
 *
 * Dispatch by `field.type` when a field is provided:
 *   - `combobox`: click `field.comboboxOpener`, wait for listbox, click the
 *     option whose visible text matches `value`.
 *   - `radio`: click `field.optionSelectors[i]` where `options[i] === value`.
 *   - `select`: `page.selectOption` (by label, fall back to value).
 *   - `checkbox`: `page.check` if value is truthy.
 *   - else: `page.fill`.
 *
 * No field → probe the tag at `selector` and pick between selectOption / fill.
 * This keeps the legacy path (main app currently sends `{selector, value}`
 * without a field) working unchanged.
 */
async function applyFills(page: Page, fills: FillPayload[] | undefined): Promise<void> {
  if (!fills?.length) return;
  for (const f of fills) {
    if (typeof f.selector !== 'string' || typeof f.value !== 'string') continue;
    if (!f.value.trim()) continue;
    try {
      const type = f.field?.type;
      if (type === 'combobox') {
        await fillCombobox(page, f.field!, f.value);
        continue;
      }
      if (type === 'radio') {
        await fillRadio(page, f.field!, f.value);
        continue;
      }
      if (type === 'checkbox') {
        const truthy = /^(1|true|yes|on|checked)$/i.test(f.value.trim());
        if (truthy) await page.check(f.selector).catch(() => {});
        continue;
      }
      if (type === 'select') {
        await page.selectOption(f.selector, { label: f.value }).catch(async () => {
          await page.selectOption(f.selector, f.value).catch(() => {});
        });
        continue;
      }
      // No field type hint: probe the tag at the selector.
      const tag = await page.evaluate(
        (sel: string) => document.querySelector(sel)?.tagName?.toLowerCase() ?? '',
        f.selector,
      ).catch(() => '');
      if (tag === 'select') {
        await page.selectOption(f.selector, { label: f.value }).catch(async () => {
          await page.selectOption(f.selector, f.value).catch(() => {});
        });
      } else {
        await page.fill(f.selector, f.value);
      }
    } catch (err) {
      console.error('[submit] fill failed', f.selector, err);
    }
  }
}

/**
 * Click the combobox opener, wait for the listbox, then click the `[role="option"]`
 * whose visible text matches `value`. Falls through silently if we can't find
 * the widget or no matching option — the subsequent submit will just re-error
 * on the same field, surfaced back to the user via the next retry.
 */
async function fillCombobox(page: Page, field: ValidationErrorField, value: string): Promise<void> {
  const opener = field.comboboxOpener || field.selector;
  if (!opener) return;
  try {
    await page.locator(opener).first().click({ timeout: 1500 });
  } catch {
    return;
  }
  try {
    await page.waitForSelector('[role="option"]', { state: 'visible', timeout: 1500 });
  } catch {
    return;
  }
  // Prefer exact-text match, then substring, then case-insensitive.
  // Restrict to `:visible` — the Greenhouse form embeds intl-tel-input's
  // 244-country listbox in the DOM at all times (display:none until opened),
  // and without this filter `.filter({ hasText: value })` would happily click
  // a hidden option if the text collides (e.g. "United States").
  const baseVisible = page.locator('[role="option"]:visible');
  const candidates = [
    baseVisible.filter({ hasText: new RegExp(`^\\s*${escapeRegex(value)}\\s*$`) }).first(),
    baseVisible.filter({ hasText: value }).first(),
    baseVisible.filter({ hasText: new RegExp(escapeRegex(value), 'i') }).first(),
  ];
  for (const cand of candidates) {
    try {
      if ((await cand.count()) > 0) {
        await cand.click({ timeout: 1500 });
        return;
      }
    } catch { /* try next */ }
  }
  // No match — close the menu so it doesn't swallow the submit click.
  try { await page.keyboard.press('Escape'); } catch { /* ignore */ }
  console.error('[submit] combobox option not found', opener, value);
}

/** Click the specific radio input whose option label matches `value`. */
async function fillRadio(page: Page, field: ValidationErrorField, value: string): Promise<void> {
  const opts = field.options ?? [];
  const sels = field.optionSelectors ?? [];
  // Index lookup by label (prefer exact, fall back to case-insensitive).
  let idx = opts.findIndex(o => o === value);
  if (idx < 0) idx = opts.findIndex(o => o.trim().toLowerCase() === value.trim().toLowerCase());
  const sel = sels[idx];
  if (idx < 0 || !sel) {
    console.error('[submit] radio option not found', field.selector, value, opts);
    return;
  }
  try {
    await page.check(sel).catch(async () => {
      // Some custom radios intercept `check` — fall back to a plain click.
      await page.click(sel).catch(() => {});
    });
  } catch (err) {
    console.error('[submit] radio click failed', sel, err);
  }
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Core click-then-verify sequence. Returns the post-submit state we need to
 * decide between success / validation errors / failure.
 */
async function clickSubmitAndCapture(params: {
  page: Page;
  submitSelector: string | null;
  application_id: number;
  session?: AgentSession;
}): Promise<{
  status: SubmissionStatus;
  confidence: number;
  evidence: string;
  post_submit_url: string;
  post_submit_title: string;
  post_submit_screenshot: string | null;
  problem_fields: ValidationErrorField[];
}> {
  const { page, submitSelector, application_id, session } = params;

  const workingSelector = await findWorkingSelector(page, submitSelector, SUBMIT_BUTTON_FALLBACKS);
  if (!workingSelector) {
    throw new Error(
      "Couldn't find a Submit button on the filled form. The page may have changed, or the site uses an unusual button pattern. Try submitting via the visible browser (JOBHUNT_HEADFUL=1).",
    );
  }

  const navPromise = page.waitForNavigation({ timeout: 30_000 }).catch(() => null);
  await page.click(workingSelector);
  await navPromise;
  await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => null);

  const post_submit_url = page.url();
  const post_submit_title = (await page.title().catch(() => '')) || '';

  const screenshotDir = path.join(userDataDir(), 'screenshots');
  const screenshotPath = path.join(screenshotDir, `submit-${application_id}.png`);
  let screenshotOk = false;
  try {
    await fsp.mkdir(screenshotDir, { recursive: true });
    await page.screenshot({ path: screenshotPath, fullPage: true });
    screenshotOk = true;
  } catch (err) {
    console.error('[submit] post-submit screenshot failed', err);
  }

  let status: SubmissionStatus = 'uncertain';
  let confidence = 0;
  let evidence = session
    ? 'Verification call did not return a usable response.'
    : 'No agent session available to verify the submission.';

  // Short-circuit: URL heuristic alone is enough for a success signal. If
  // it's not a confirmation URL, try the agent.
  if (isConfirmationUrl(post_submit_url)) {
    status = 'success';
    confidence = 1.0;
    evidence = 'URL path matches confirmation pattern';
  } else if (session) {
    try {
      const bodyText = await page
        .evaluate(() => (document.body?.innerText ?? '').slice(0, 4000))
        .catch(() => '');
      const v = await verifySubmission(session, {
        url: post_submit_url,
        title: post_submit_title,
        pageText: bodyText,
      });
      status = v.status;
      confidence = v.confidence;
      evidence = v.evidence;
    } catch (err) {
      console.error('[submit] verifySubmission failed', err);
    }
  }

  // Scan for validation errors regardless of what the agent said. The
  // orchestrator uses this list only when status !== 'success'.
  let problem_fields: ValidationErrorField[] = [];
  if (status !== 'success') {
    try {
      problem_fields = await extractValidationErrors(page);
    } catch (err) {
      console.error('[submit] extractValidationErrors failed', err);
    }
  }

  return {
    status,
    confidence,
    evidence,
    post_submit_url,
    post_submit_title,
    post_submit_screenshot: screenshotOk ? screenshotPath : null,
    problem_fields,
  };
}

/**
 * Given the raw click-and-verify result, orchestrate the downstream
 * bookkeeping (persist row, maybe register pending, emit progress). Shared
 * between the initial submit + retrySubmit paths.
 */
async function finalizeAttempt(params: {
  db: Database;
  application_id: number;
  page: Page;
  submitSelector: string | null;
  capture: Awaited<ReturnType<typeof clickSubmitAndCapture>>;
}): Promise<SubmitResult> {
  const { db, application_id, page, submitSelector, capture } = params;
  const apps = new ApplicationsRepo(db);
  const job = apps.getById(application_id);
  const jobId = job?.job_id ?? -1;

  // -------- Success: clean up page, mark the job, close out. ------------
  if (capture.status === 'success') {
    validationRetries.delete(application_id);
    const outcome = buildOutcome({
      status: 'success',
      confidence: capture.confidence,
      evidence: capture.evidence,
      post_submit_url: capture.post_submit_url,
      post_submit_title: capture.post_submit_title,
      post_submit_screenshot: capture.post_submit_screenshot,
    });
    apps.markSubmitted(application_id, outcome);
    new JobsRepo(db).updateStatus(jobId, 'submitted');
    await page.close().catch(() => { /* ignore */ });
    return {
      ok: true,
      outcome,
      status: 'success',
      confidence: capture.confidence,
      evidence: capture.evidence,
      post_submit_url: capture.post_submit_url,
      post_submit_title: capture.post_submit_title,
      post_submit_screenshot: capture.post_submit_screenshot ?? undefined,
    };
  }

  // -------- Validation errors detected → recovery loop. -----------------
  if (capture.problem_fields.length > 0) {
    const currentRetries = validationRetries.get(application_id) ?? 0;

    if (currentRetries >= MAX_VALIDATION_RETRIES) {
      // Give up. Close the page. Mark submitted with 'exhausted' outcome so
      // the UI can show the final screenshot and problem list.
      validationRetries.delete(application_id);
      const outcome = buildOutcome({
        status: 'exhausted',
        confidence: capture.confidence,
        evidence: `Tried ${MAX_VALIDATION_RETRIES} fixes — still failing. ${capture.evidence}`,
        post_submit_url: capture.post_submit_url,
        post_submit_title: capture.post_submit_title,
        post_submit_screenshot: capture.post_submit_screenshot,
        problem_fields: capture.problem_fields,
        retry_count: MAX_VALIDATION_RETRIES,
      });
      apps.markSubmitted(application_id, outcome);
      new JobsRepo(db).updateStatus(jobId, 'failed');
      await page.close().catch(() => { /* ignore */ });
      return {
        ok: true,
        outcome,
        status: 'exhausted',
        confidence: capture.confidence,
        evidence: `Tried ${MAX_VALIDATION_RETRIES} fixes — still failing. ${capture.evidence}`,
        post_submit_url: capture.post_submit_url,
        post_submit_title: capture.post_submit_title,
        post_submit_screenshot: capture.post_submit_screenshot ?? undefined,
        problem_fields: capture.problem_fields,
        retry_count: MAX_VALIDATION_RETRIES,
      };
    }

    // Keep page alive. Bump retry counter. Emit event. Persist outcome.
    const nextRetry = currentRetries + 1;
    validationRetries.set(application_id, nextRetry);
    registerPending(application_id, { page, submitSelector });

    const outcome = buildOutcome({
      status: 'needs_validation_fix',
      confidence: capture.confidence,
      evidence: capture.evidence,
      post_submit_url: capture.post_submit_url,
      post_submit_title: capture.post_submit_title,
      post_submit_screenshot: capture.post_submit_screenshot,
      problem_fields: capture.problem_fields,
      retry_count: nextRetry,
    });
    // Overwrite the outcome column so the review panel can resume if the user
    // closes JobHunt. We call `markSubmitted` so the `submitted_at` column is
    // populated — but we DON'T flip the job to 'submitted'; leave it at
    // 'ready_to_submit' so the Review panel stays available.
    apps.markSubmitted(application_id, outcome);
    new JobsRepo(db).updateStatus(jobId, 'ready_to_submit');

    const domain = hostnameOf(capture.post_submit_url);
    emitProgress(application_id, jobId, 'needs_validation_fix',
      `Validation errors on ${domain} — ${capture.problem_fields.length} field${capture.problem_fields.length === 1 ? '' : 's'} need attention`,
      {
        domain,
        screenshot_path: capture.post_submit_screenshot,
        problem_fields: capture.problem_fields,
        retry_count: nextRetry,
        max_retries: MAX_VALIDATION_RETRIES,
      },
    );

    return {
      ok: true,
      outcome,
      status: 'needs_validation_fix',
      confidence: capture.confidence,
      evidence: capture.evidence,
      post_submit_url: capture.post_submit_url,
      post_submit_title: capture.post_submit_title,
      post_submit_screenshot: capture.post_submit_screenshot ?? undefined,
      problem_fields: capture.problem_fields,
      retry_count: nextRetry,
    };
  }

  // -------- Failure or uncertain with no detected fields. ---------------
  validationRetries.delete(application_id);
  const outcome = buildOutcome({
    status: capture.status,
    confidence: capture.confidence,
    evidence: capture.evidence,
    post_submit_url: capture.post_submit_url,
    post_submit_title: capture.post_submit_title,
    post_submit_screenshot: capture.post_submit_screenshot,
  });
  apps.markSubmitted(application_id, outcome);
  const nextStatus =
    capture.status === 'failure' ? 'failed' :
    'submitted'; // 'uncertain' → still 'submitted' but UI surfaces the uncertainty
  new JobsRepo(db).updateStatus(jobId, nextStatus);
  await page.close().catch(() => { /* ignore */ });
  return {
    ok: true,
    outcome,
    status: capture.status,
    confidence: capture.confidence,
    evidence: capture.evidence,
    post_submit_url: capture.post_submit_url,
    post_submit_title: capture.post_submit_title,
    post_submit_screenshot: capture.post_submit_screenshot ?? undefined,
  };
}

/**
 * Initial submit — called from the Review panel when the user clicks
 * "Submit application". Pulls the kept-alive page from the pending
 * registry, applies any manual fills, and runs the click-and-verify
 * pipeline.
 */
export async function submitApplication(params: SubmitInput): Promise<SubmitResult> {
  const { db, application_id, manual_fills, session } = params;

  const pending = takePending(application_id);
  if (!pending) {
    throw new Error(
      'This application is no longer ready to submit. The kept-alive page expired (30 min) or the app was restarted. Re-run Apply on this job.',
    );
  }
  const { page, submitSelector } = pending;

  try {
    await applyFills(page, manual_fills);
    const capture = await clickSubmitAndCapture({ page, submitSelector, application_id, session });
    return await finalizeAttempt({ db, application_id, page, submitSelector, capture });
  } catch (err) {
    await page.close().catch(() => { /* ignore */ });
    validationRetries.delete(application_id);
    throw err;
  }
}

/**
 * Retry path — called after the user fills missing fields in the
 * ValidationFixModal. The page was re-registered by the previous attempt;
 * we take it again, apply the new fills, and re-run click-and-verify.
 */
export async function retrySubmit(params: RetrySubmitInput): Promise<SubmitResult> {
  const { db, application_id, fills, session } = params;

  const pending = takePending(application_id);
  if (!pending) {
    throw new Error(
      'The kept-alive page for this application expired. Click Apply again to start over.',
    );
  }
  const { page, submitSelector } = pending;

  try {
    await applyFills(page, fills);
    const capture = await clickSubmitAndCapture({ page, submitSelector, application_id, session });
    return await finalizeAttempt({ db, application_id, page, submitSelector, capture });
  } catch (err) {
    await page.close().catch(() => { /* ignore */ });
    validationRetries.delete(application_id);
    throw err;
  }
}
