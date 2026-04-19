import { JobsRepo } from '../db/repositories/jobs';
import { ApplicationsRepo } from '../db/repositories/applications';
import { ResumesRepo } from '../db/repositories/resumes';
import { getBrowserContext, openPage } from '../browser/runner';
import { renderResumePdf } from '../browser/pdf';
import { extractJobFromDom } from '../agent/tools/read-page';
import { tailorResume } from '../agent/tools/tailor-resume';
import { AgentSession } from '../agent/session';
import type { Database } from 'better-sqlite3';
import path from 'node:path';

export interface ApplyResult {
  job_id: number;
  application_id: number;
  pdf_path: string;
  fabrication_flags: string[];
}

function defaultPdfDir(): string {
  try {
    const electron = require('electron');
    if (electron?.app?.getPath) return path.join(electron.app.getPath('userData'), 'resumes');
  } catch { /* not in Electron */ }
  return path.join(require('node:os').tmpdir(), 'jobhunt-resumes');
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

  const job_id = jobs.insert({ user_id, url, source: 'paste' });

  try {
    const page = await openPage(url);
    let extracted;
    try {
      const html = await page.content();
      extracted = extractJobFromDom(html);
    } finally {
      await page.close().catch(() => { /* ignore */ });
    }
    jobs.updateExtracted(job_id, extracted);

    const resume = resumes.getLatestByUser(user_id);
    if (!resume) throw new Error('No resume on file. Save one in the editor first.');

    const tailored = await tailorResume(session, {
      base_md: resume.base_md,
      all_skills_md: resume.all_skills_md,
      jd_text: extracted.jd_text,
    });

    const pdfPath = path.join(params.pdfDir ?? defaultPdfDir(), `job-${job_id}.pdf`);
    const ctx = await getBrowserContext();
    await renderResumePdf(ctx, tailored.tailored_md, pdfPath);
    jobs.updateStatus(job_id, 'rendered');

    const application_id = apps.insert({
      job_id,
      resume_version_id: resume.id,
      tailored_md: tailored.tailored_md,
      tailored_pdf_path: pdfPath,
      mode: 'review',
    });

    return {
      job_id,
      application_id,
      pdf_path: pdfPath,
      fabrication_flags: tailored.fabrication.flagged,
    };
  } catch (err) {
    jobs.updateStatus(job_id, 'failed');
    throw err;
  }
}
