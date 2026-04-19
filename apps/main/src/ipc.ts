import { ipcMain } from 'electron';
import { getDb } from './db/client';
import { applyToJob } from './flows/apply-to-job';
import { createSession } from './agent/session';
import { JobsRepo } from './db/repositories/jobs';
import { ResumesRepo } from './db/repositories/resumes';
import { ApplicationsRepo } from './db/repositories/applications';

export function registerIpcHandlers(): void {
  ipcMain.handle('ping', () => 'pong');

  ipcMain.handle('resume:get', async () => {
    const db = getDb();
    return new ResumesRepo(db).getLatestByUser(1) ?? null;
  });

  ipcMain.handle('resume:save', async (_e, { base_md, all_skills_md }: { base_md: string; all_skills_md: string }) => {
    const db = getDb();
    return new ResumesRepo(db).save(1, base_md, all_skills_md);
  });

  ipcMain.handle('job:list', async () => {
    const db = getDb();
    return new JobsRepo(db).listByUser(1);
  });

  ipcMain.handle('job:apply', async (_e, { url }: { url: string }) => {
    const db = getDb();
    const session = await createSession();
    return applyToJob({ db, session, user_id: 1, url });
  });

  ipcMain.handle('application:getByJob', async (_e, { job_id }: { job_id: number }) => {
    const db = getDb();
    return new ApplicationsRepo(db).getByJobId(job_id);
  });
}
