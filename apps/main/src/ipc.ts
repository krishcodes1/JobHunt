import { ipcMain, shell, BrowserWindow } from 'electron';
import { getDb } from './db/client';
import { applyToJob } from './flows/apply-to-job';
import { createSession } from './agent/session';
import { JobsRepo } from './db/repositories/jobs';
import { ResumesRepo } from './db/repositories/resumes';
import { ApplicationsRepo } from './db/repositories/applications';
import { checkFabrication } from './agent/tools/fabrication-guard';

function wrapHandler<T extends unknown[], R>(name: string, fn: (...args: T) => Promise<R>) {
  return async (...args: T): Promise<R> => {
    try {
      return await fn(...args);
    } catch (err) {
      console.error(`[${name}]`, err);
      throw err;
    }
  };
}

export function registerIpcHandlers(): void {
  ipcMain.handle('ping', () => 'pong');

  ipcMain.handle('resume:get', wrapHandler('resume:get', async () => {
    const db = getDb();
    return new ResumesRepo(db).getLatestByUser(1) ?? null;
  }));

  ipcMain.handle('resume:save', wrapHandler('resume:save', async (_e, { base_md, all_skills_md }: { base_md: string; all_skills_md: string }) => {
    const db = getDb();
    return new ResumesRepo(db).save(1, base_md, all_skills_md);
  }));

  ipcMain.handle('resume:importFromFile', wrapHandler('resume:importFromFile', async (e) => {
    const session = await createSession();
    const sender = BrowserWindow.fromWebContents(e.sender) ?? undefined;
    const { importFromFile } = await import('./resume/import');
    return importFromFile(session, { window: sender });
  }));

  ipcMain.handle('profile:get', wrapHandler('profile:get', async () => {
    const db = getDb();
    const { UsersRepo } = await import('./db/repositories/users');
    return new UsersRepo(db).getById(1) ?? null;
  }));

  ipcMain.handle('profile:save', wrapHandler('profile:save', async (_e, patch: Record<string, string>) => {
    const db = getDb();
    const { UsersRepo } = await import('./db/repositories/users');
    const repo = new UsersRepo(db);
    repo.updateProfile(1, patch);
    return repo.getById(1) ?? null;
  }));

  ipcMain.handle('job:list', wrapHandler('job:list', async () => {
    const db = getDb();
    return new JobsRepo(db).listByUser(1);
  }));

  ipcMain.handle('job:apply', wrapHandler('job:apply', async (_e, { url }: { url: string }) => {
    const db = getDb();
    const session = await createSession();
    return applyToJob({ db, session, user_id: 1, url });
  }));

  ipcMain.handle('application:getByJob', wrapHandler('application:getByJob', async (_e, { job_id }: { job_id: number }) => {
    const db = getDb();
    const app = new ApplicationsRepo(db).getByJobId(job_id);
    if (!app) return null;
    const job = new JobsRepo(db).getById(job_id);
    const resume = new ResumesRepo(db).getLatestByUser(1);
    const fabrication_flags = resume
      ? checkFabrication(resume.base_md, resume.all_skills_md, app.tailored_md).flagged
      : [];
    return { ...app, job: job ?? null, fabrication_flags };
  }));

  ipcMain.handle('application:openPdf', wrapHandler('application:openPdf', async (_e, { path }: { path: string }) => {
    return shell.openPath(path);
  }));

  ipcMain.handle('application:submit', wrapHandler('application:submit',
    async (_e, args: { application_id: number; manual_fills?: Array<{ selector: string; value: string }> }) => {
      const db = getDb();
      const session = await createSession();
      const { submitApplication } = await import('./flows/submit-application');
      return submitApplication({
        db,
        application_id: args.application_id,
        manual_fills: args.manual_fills,
        session,
      });
    }
  ));

  ipcMain.handle('applyContinue:provideLogin', wrapHandler('applyContinue:provideLogin',
    async (_e, args: { application_id: number; email: string; password: string; remember: boolean }) => {
      const { deliver } = await import('./flows/pause-registry');
      return deliver(args.application_id, 'login', args);
    }
  ));
  ipcMain.handle('applyContinue:provideSignup', wrapHandler('applyContinue:provideSignup',
    async (_e, args: { application_id: number; email: string; password: string }) => {
      const { deliver } = await import('./flows/pause-registry');
      return deliver(args.application_id, 'signup', args);
    }
  ));
  ipcMain.handle('applyContinue:provideCode', wrapHandler('applyContinue:provideCode',
    async (_e, args: { application_id: number; code: string }) => {
      const { deliver } = await import('./flows/pause-registry');
      return deliver(args.application_id, 'code', args);
    }
  ));
  ipcMain.handle('applyContinue:cancel', wrapHandler('applyContinue:cancel',
    async (_e, args: { application_id: number; kind: 'login' | 'signup' | 'code' }) => {
      const { cancel } = await import('./flows/pause-registry');
      return cancel(args.application_id, args.kind, 'User canceled');
    }
  ));
}
