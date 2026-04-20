import { JobsRepo } from '../db/repositories/jobs';
import { ApplicationsRepo } from '../db/repositories/applications';
import { ResumesRepo } from '../db/repositories/resumes';
import { UsersRepo } from '../db/repositories/users';
import { getBrowserContext, openPage } from '../browser/runner';
import { renderResumePdf } from '../browser/pdf';
import { extractJobFromDom } from '../agent/tools/read-page';
import { tailorResume } from '../agent/tools/tailor-resume';
import { draftCoverLetter } from '../agent/tools/draft-cover-letter';
import { fillForm } from '../agent/tools/fill-form';
import { classifyPage } from '../agent/tools/classify-page';
import { handleLogin } from './handle-login';
import { handleSignup } from './handle-signup';
import { handleCode } from './handle-code';
import { registerPending } from '../browser/pending';
import type { AgentSession } from '../agent/session';
import type { Database } from 'better-sqlite3';
import path from 'node:path';
import fsp from 'node:fs/promises';

function emitProgress(job_id: number, stage: string, message: string, extras?: Record<string, unknown>): void {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { BrowserWindow } = require('electron');
    for (const win of BrowserWindow.getAllWindows()) {
      win.webContents.send('apply:progress', { job_id, stage, message, ...(extras ?? {}) });
    }
  } catch { /* not in Electron runtime (e.g., tests) */ }
}

function extractDomain(url: string): string {
  try { return new URL(url).hostname; } catch { return url; }
}

function userDataDir(): string {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const electron = require('electron');
    if (electron?.app?.getPath) return electron.app.getPath('userData');
  } catch { /* not in Electron */ }
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  return require('node:os').tmpdir();
}

function defaultPdfDir(): string {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const electron = require('electron');
    if (electron?.app?.getPath) return path.join(electron.app.getPath('userData'), 'resumes');
  } catch { /* not in Electron */ }
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  return path.join(require('node:os').tmpdir(), 'jobhunt-resumes');
}

export interface ApplyResult {
  job_id: number;
  application_id: number;
  pdf_path: string;
  fabrication_flags: string[];
  form_filled: boolean;
  filled_count: number;
  unfilled_count: number;
}

export async function applyToJob(params: {
  db: Database;
  session: AgentSession;
  user_id: number;
  url: string;
  pdfDir?: string;
}): Promise<ApplyResult> {
  const { db, session, user_id, url } = params;
  const jobs = new JobsRepo(db);
  const apps = new ApplicationsRepo(db);
  const resumes = new ResumesRepo(db);
  const users = new UsersRepo(db);

  const job_id = jobs.insert({ user_id, url, source: 'paste' });
  emitProgress(job_id, 'queued', 'Queued…');

  try {
    // 1. Open the URL once. We keep the page alive past the extract step so
    //    the form-fill step can reuse it. Closed if fill_form fails.
    emitProgress(job_id, 'extracting', 'Loading job page…');
    const page = await openPage(url);

    // 2. Extract JD
    const html = await page.content();
    const extracted = extractJobFromDom(html);
    jobs.updateExtracted(job_id, extracted);
    emitProgress(job_id, 'tailoring', 'Tailoring your resume…');

    // 3. Tailor resume
    const resume = resumes.getLatestByUser(user_id);
    if (!resume) {
      await page.close().catch(() => { /* ignore */ });
      throw new Error('No resume on file. Save one in the Resume tab first.');
    }
    // Run tailor-resume and draft-cover-letter in parallel. The cover letter is
    // a best-effort enhancement — if it fails (timeout, malformed response,
    // profile missing), apply still succeeds with a null letter. Tailoring is
    // the critical path and its failures still bubble up.
    const userForLetter = users.getById(user_id);
    const coverLetterPromise: Promise<{ md: string | null; flags: string[] }> =
      userForLetter
        ? draftCoverLetter(session, {
            base_md: resume.base_md,
            jd_text: extracted.jd_text,
            job_title: extracted.title ?? '',
            job_company: extracted.company ?? '',
            user_profile: userForLetter,
          })
            .then(r => ({ md: r.letter_md, flags: r.fabrication.flagged }))
            .catch(err => {
              console.error('[apply-to-job] draft-cover-letter failed (non-fatal):', err);
              return { md: null, flags: [] };
            })
        : Promise.resolve({ md: null, flags: [] });

    const [tailored, coverLetter] = await Promise.all([
      tailorResume(session, {
        base_md: resume.base_md,
        all_skills_md: resume.all_skills_md,
        jd_text: extracted.jd_text,
      }),
      coverLetterPromise,
    ]);

    // 4. Render PDF
    const pdfPath = path.join(params.pdfDir ?? defaultPdfDir(), `job-${job_id}.pdf`);
    const ctx = await getBrowserContext();
    await renderResumePdf(ctx, tailored.tailored_md, pdfPath);
    jobs.updateStatus(job_id, 'rendered');
    emitProgress(job_id, 'filling', 'Filling the application form…');

    // 5. Insert application row
    const application_id = apps.insert({
      job_id,
      resume_version_id: resume.id,
      tailored_md: tailored.tailored_md,
      tailored_pdf_path: pdfPath,
      mode: 'review',
    });

    if (coverLetter.md) {
      apps.updateCoverLetter(application_id, coverLetter.md);
    }

    // Classify the current page and dispatch to login / signup / code handlers
    // until we either reach an application form, hit an unrecoverable page, or
    // loop too many times.
    const domain = extractDomain(url);
    const MAX_AUTH_STEPS = 5;
    const MAX_CONSECUTIVE_SAME_KIND = 2;
    let final_classification_kind: string = 'unknown';
    let lastKind: string | null = null;
    let sameKindCount = 0;

    for (let step = 0; step < MAX_AUTH_STEPS; step++) {
      const currentHtml = await page.content();
      const classification = await classifyPage(session, { url: page.url(), html: currentHtml });
      final_classification_kind = classification.kind;

      if (classification.kind === 'application' || classification.kind === 'unknown') {
        break;
      }

      if (classification.kind === 'sso_only') {
        throw new Error('This site only supports SSO (Google / Apple / Microsoft) login, which JobHunt doesn\'t handle yet.');
      }

      // Bail out if the same auth kind keeps appearing — usually means credentials
      // were wrong (or the code was mistyped) and we'd otherwise loop through the
      // modal N times before timing out with a vague error.
      if (classification.kind === lastKind) {
        sameKindCount += 1;
        if (sameKindCount > MAX_CONSECUTIVE_SAME_KIND) {
          const label =
            classification.kind === 'login' ? 'Login' :
            classification.kind === 'signup' ? 'Sign-up' :
            classification.kind === 'verification_code' ? 'Verification' :
            'Authentication';
          throw new Error(
            `${label} failed ${MAX_CONSECUTIVE_SAME_KIND + 1} times on ${domain}. Double-check the credentials (or code) and try Apply again.`,
          );
        }
      } else {
        lastKind = classification.kind;
        sameKindCount = 1;
      }

      const bindProgress = (stage: string, message: string, extras?: Record<string, unknown>) =>
        emitProgress(job_id, stage, message, { ...extras, application_id });

      try {
        if (classification.kind === 'login') {
          emitProgress(job_id, 'authenticating', 'Sign in required…');
          await handleLogin({ db, page, classification, application_id, domain, emitProgress: bindProgress });
        } else if (classification.kind === 'signup') {
          emitProgress(job_id, 'authenticating', 'Account creation required…');
          const userRow = users.getById(user_id);
          const profileEmail = userRow?.email ?? '';
          await handleSignup({ db, page, classification, application_id, domain, profileEmail, emitProgress: bindProgress });
        } else if (classification.kind === 'verification_code') {
          emitProgress(job_id, 'authenticating', 'Verification code required…');
          await handleCode({ page, classification, application_id, domain, emitProgress: bindProgress });
        }
      } catch (handlerErr) {
        console.error('[apply-to-job] auth-handler step failed:', handlerErr);
        // Treat as unrecoverable for this apply — surface the error.
        throw handlerErr;
      }
    }

    // Re-emit the "filling" stage now that we've navigated past any auth walls.
    emitProgress(job_id, 'filling', 'Filling the application form…');

    // 6. Form-fill step — best-effort. Failures don't kill the apply flow.
    let formFilled = false;
    let filledCount = 0;
    let unfilledCount = 0;
    try {
      const user = users.getById(user_id);
      if (!user) throw new Error('User profile missing');

      const fill = await fillForm(session, {
        browserPage: page,
        user,
        resumeMd: tailored.tailored_md,
        tailoredPdfPath: pdfPath,
        jobTitle: extracted.title,
        jobCompany: extracted.company,
        jdText: extracted.jd_text,
        coverLetterMd: coverLetter.md,
      });

      const screenshotPath = path.join(userDataDir(), 'screenshots', `apply-${application_id}.png`);
      await fsp.mkdir(path.dirname(screenshotPath), { recursive: true });
      await page.screenshot({ path: screenshotPath, fullPage: true });

      apps.updateApplyArtifacts(application_id, {
        filled_fields_json: JSON.stringify({ filled: fill.filled, unfilled: fill.unfilled }),
        screenshot_path: screenshotPath,
        apply_form_url: url,
      });
      jobs.updateStatus(job_id, 'ready_to_submit');
      registerPending(application_id, { page, submitSelector: fill.submitSelector });
      emitProgress(job_id, 'ready', 'Ready to review.');

      formFilled = true;
      filledCount = fill.filled.length;
      unfilledCount = fill.unfilled.length;
    } catch (err) {
      console.error(`[apply-to-job] fill-form step failed (last page kind: ${final_classification_kind}):`, err);
      await page.close().catch(() => { /* ignore */ });
      emitProgress(job_id, 'done_partial', 'Resume ready. Form couldn\'t be filled — you\'ll apply manually.');
    }

    return {
      job_id,
      application_id,
      pdf_path: pdfPath,
      fabrication_flags: tailored.fabrication.flagged,
      form_filled: formFilled,
      filled_count: filledCount,
      unfilled_count: unfilledCount,
    };
  } catch (err) {
    jobs.updateStatus(job_id, 'failed');
    emitProgress(job_id, 'failed', 'Apply failed.');
    throw err;
  }
}
