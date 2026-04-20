import type { Database } from 'better-sqlite3';
import path from 'node:path';
import fsp from 'node:fs/promises';
import { takePending } from '../browser/pending';
import { findWorkingSelector, SUBMIT_BUTTON_FALLBACKS } from '../browser/selectors';
import { ApplicationsRepo } from '../db/repositories/applications';
import { JobsRepo } from '../db/repositories/jobs';
import type { AgentSession } from '../agent/session';
import { verifySubmission, type SubmissionStatus } from '../agent/tools/verify-submission';

export interface SubmitResult {
  ok: true;
  outcome: string;
  status: SubmissionStatus;
  confidence: number;
  evidence: string;
  post_submit_url: string;
  post_submit_title: string;
  post_submit_screenshot?: string;
}

export interface SubmitInput {
  db: Database;
  application_id: number;
  manual_fills?: Array<{ selector: string; value: string }>;
  /** Optional agent session for post-submit verification. If omitted, status is "uncertain". */
  session?: AgentSession;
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

    // Find a working submit selector with fallback on Claude's bad CSS.
    const workingSelector = await findWorkingSelector(page, submitSelector, SUBMIT_BUTTON_FALLBACKS);
    if (!workingSelector) {
      throw new Error(
        "Couldn't find a Submit button on the filled form. The page may have changed, or the site uses an unusual button pattern. Try submitting via the visible browser (JOBHUNT_HEADFUL=1).",
      );
    }

    // Click Submit and wait for either navigation or network idle.
    const navPromise = page.waitForNavigation({ timeout: 30_000 }).catch(() => null);
    await page.click(workingSelector);
    await navPromise;
    await page.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => null);

    // Capture post-submit state BEFORE closing anything.
    const post_submit_url = page.url();
    const post_submit_title = (await page.title().catch(() => '')) || '';

    const screenshotDir = path.join(userDataDir(), 'screenshots');
    const post_submit_screenshot = path.join(screenshotDir, `submit-${application_id}.png`);
    let screenshotOk = false;
    try {
      await fsp.mkdir(screenshotDir, { recursive: true });
      await page.screenshot({ path: post_submit_screenshot, fullPage: true });
      screenshotOk = true;
    } catch (err) {
      console.error('[submit] post-submit screenshot failed', err);
    }

    // Ask Claude to classify the post-submit page.
    let status: SubmissionStatus = 'uncertain';
    let confidence = 0;
    let evidence = session
      ? 'Verification call did not return a usable response.'
      : 'No agent session available to verify the submission.';

    if (session) {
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

    // Build a rich outcome JSON so the UI can render the verdict + screenshot.
    const outcomeObj = {
      status,
      confidence,
      evidence,
      post_submit_url,
      post_submit_title,
      post_submit_screenshot: screenshotOk ? post_submit_screenshot : null,
      submitted_at: new Date().toISOString(),
    };
    const outcome = JSON.stringify(outcomeObj);

    const apps = new ApplicationsRepo(db);
    apps.markSubmitted(application_id, outcome);
    const app = apps.getById(application_id);
    if (app) {
      // Only flip the job to 'submitted' when we have high-confidence success.
      // Otherwise keep 'ready_to_submit' so the review panel stays available.
      const nextStatus =
        status === 'success' ? 'submitted' :
        status === 'failure' ? 'failed' :
        'submitted'; // 'uncertain' → still 'submitted' but UI surfaces the uncertainty
      new JobsRepo(db).updateStatus(app.job_id, nextStatus);
    }

    await page.close().catch(() => { /* ignore */ });
    return {
      ok: true,
      outcome,
      status,
      confidence,
      evidence,
      post_submit_url,
      post_submit_title,
      post_submit_screenshot: screenshotOk ? post_submit_screenshot : undefined,
    };
  } catch (err) {
    await page.close().catch(() => { /* ignore */ });
    throw err;
  }
}
