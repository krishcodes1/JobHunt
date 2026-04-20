import type { Database } from 'better-sqlite3';
import { takePending } from '../browser/pending';
import { findWorkingSelector, SUBMIT_BUTTON_FALLBACKS } from '../browser/selectors';
import { ApplicationsRepo } from '../db/repositories/applications';
import { JobsRepo } from '../db/repositories/jobs';

export interface SubmitResult { ok: true; outcome: string }
export interface SubmitInput {
  db: Database;
  application_id: number;
  manual_fills?: Array<{ selector: string; value: string }>;
}

export async function submitApplication(params: SubmitInput): Promise<SubmitResult> {
  const { db, application_id, manual_fills } = params;

  const pending = takePending(application_id);
  if (!pending) {
    throw new Error(
      'This application is no longer ready to submit. The kept-alive page expired (30 min) or the app was restarted. Re-run Apply on this job.',
    );
  }
  const { page, submitSelector } = pending;

  try {
    // Apply any user-provided manual fills (from the Review panel's inline inputs)
    if (manual_fills && manual_fills.length > 0) {
      for (const f of manual_fills) {
        if (typeof f.selector !== 'string' || typeof f.value !== 'string') continue;
        if (!f.value.trim()) continue;
        try {
          await page.fill(f.selector, f.value);
        } catch (err) {
          console.error('[submit] manual fill failed', f.selector, err);
        }
      }
    }

    // Find a working submit selector. Claude's first guess (submitSelector)
    // is tried first, but it's sometimes invalid CSS (e.g. `button:contains(...)`
    // which is jQuery-only) or points at a stale element. Fall back to common
    // patterns before giving up.
    const workingSelector = await findWorkingSelector(
      page,
      submitSelector,
      SUBMIT_BUTTON_FALLBACKS,
    );
    if (!workingSelector) {
      throw new Error(
        "Couldn't find a Submit button on the filled form. The page may have changed, or the site uses an unusual button pattern. Try submitting via the visible browser (JOBHUNT_HEADFUL=1).",
      );
    }

    // Click Submit and wait briefly for either navigation or a network idle
    // moment. Some ATSs show a modal rather than navigating; we detect either.
    const navPromise = page.waitForNavigation({ timeout: 30_000 }).catch(() => null);
    await page.click(workingSelector);
    await navPromise;
    // Give the SPA flavor a moment to render confirmation
    await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => null);

    const url = page.url();
    const title = (await page.title().catch(() => '')) || '';
    const outcome = `Submitted. Page after submit: ${url}${title ? ` — ${title}` : ''}`;

    const apps = new ApplicationsRepo(db);
    apps.markSubmitted(application_id, outcome);
    const app = apps.getById(application_id);
    if (app) {
      new JobsRepo(db).updateStatus(app.job_id, 'submitted');
    }

    await page.close().catch(() => { /* ignore */ });
    return { ok: true, outcome };
  } catch (err) {
    // Don't leave the tab hanging; the pending entry is already gone.
    await page.close().catch(() => { /* ignore */ });
    throw err;
  }
}
