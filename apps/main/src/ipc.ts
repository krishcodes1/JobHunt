import { ipcMain, shell, BrowserWindow } from 'electron';
import { getDb } from './db/client';
import { applyToJob } from './flows/apply-to-job';
import { createSession } from './agent/session';
import { JobsRepo } from './db/repositories/jobs';
import { assertPipelineState } from './pipeline/states';
import { ResumesRepo } from './db/repositories/resumes';
import { ApplicationsRepo } from './db/repositories/applications';
import { UsersRepo } from './db/repositories/users';
import { checkFabrication } from './agent/tools/fabrication-guard';
import { submitApplication } from './flows/submit-application';
import { deliver, cancel } from './flows/pause-registry';
import { importFromFile } from './resume/import';
import {
  SearchesRepo,
  normalizeFilters,
  type SearchFilters,
} from './db/repositories/searches';
import { SearchMatchesRepo } from './db/repositories/search-matches';
import { runSearch } from './discovery/scheduler';
import { companyResearch } from './research/composite';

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
    return importFromFile(session, { window: sender });
  }));

  ipcMain.handle('profile:get', wrapHandler('profile:get', async () => {
    const db = getDb();
    return new UsersRepo(db).getById(1) ?? null;
  }));

  ipcMain.handle('profile:save', wrapHandler('profile:save', async (_e, patch: Record<string, string>) => {
    const db = getDb();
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

  ipcMain.handle('job:updatePipeline', wrapHandler('job:updatePipeline',
    async (_e, args: { job_id: number; state: string; notes: string }) => {
      const db = getDb();
      const repo = new JobsRepo(db);
      // Validate at the trust boundary — reject bad state strings from the
      // renderer before they reach the DB's NOT NULL default.
      const state = assertPipelineState(args.state);
      const notes = typeof args.notes === 'string' ? args.notes : '';
      repo.updatePipeline(args.job_id, { state, notes });
      return repo.getById(args.job_id) ?? null;
    }
  ));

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

  ipcMain.handle('application:updateCoverLetter', wrapHandler('application:updateCoverLetter',
    async (_e, args: { application_id: number; cover_letter_md: string }) => {
      const db = getDb();
      new ApplicationsRepo(db).updateCoverLetter(args.application_id, args.cover_letter_md);
      return { ok: true };
    }
  ));

  ipcMain.handle('application:submit', wrapHandler('application:submit',
    async (_e, args: { application_id: number; manual_fills?: Array<{ selector: string; value: string }> }) => {
      const db = getDb();
      const session = await createSession();
      return submitApplication({
        db,
        application_id: args.application_id,
        manual_fills: args.manual_fills,
        session,
      });
    }
  ));

  ipcMain.handle('applyContinue:provideLogin', wrapHandler('applyContinue:provideLogin',
    async (_e, args: { application_id: number; email: string; password: string; remember: boolean }) =>
      deliver(args.application_id, 'login', args)
  ));
  ipcMain.handle('applyContinue:provideSignup', wrapHandler('applyContinue:provideSignup',
    async (_e, args: { application_id: number; email: string; password: string }) =>
      deliver(args.application_id, 'signup', args)
  ));
  ipcMain.handle('applyContinue:provideCode', wrapHandler('applyContinue:provideCode',
    async (_e, args: { application_id: number; code: string }) =>
      deliver(args.application_id, 'code', args)
  ));
  ipcMain.handle('applyContinue:cancel', wrapHandler('applyContinue:cancel',
    async (_e, args: { application_id: number; kind: 'login' | 'signup' | 'code' }) =>
      cancel(args.application_id, args.kind, 'User canceled')
  ));

  ipcMain.handle('search:list', wrapHandler('search:list', async () => {
    const db = getDb();
    const searches = new SearchesRepo(db).listByUser(1);
    const matchesRepo = new SearchMatchesRepo(db);
    return searches.map(s => ({
      ...s,
      match_count: matchesRepo.countBySearch(s.id),
      new_since_last_run: s.last_run_at == null ? 0 : matchesRepo.countNewSince(s.id, s.last_run_at - 1),
    }));
  }));

  ipcMain.handle('search:create', wrapHandler('search:create',
    async (_e, args: { name: string; filters: Partial<SearchFilters> }) => {
      const db = getDb();
      const repo = new SearchesRepo(db);
      const id = repo.insert({
        user_id: 1,
        name: args.name.trim() || 'Untitled search',
        filters: normalizeFilters(args.filters),
      });
      return repo.getById(id);
    }));

  ipcMain.handle('search:update', wrapHandler('search:update',
    async (_e, args: { id: number; name?: string; filters?: Partial<SearchFilters> }) => {
      const db = getDb();
      const repo = new SearchesRepo(db);
      repo.update(args.id, {
        name: args.name,
        filters: args.filters ? normalizeFilters(args.filters) : undefined,
      });
      return repo.getById(args.id);
    }));

  ipcMain.handle('search:delete', wrapHandler('search:delete',
    async (_e, args: { id: number }) => {
      const db = getDb();
      new SearchesRepo(db).delete(args.id);
      return { ok: true };
    }));

  ipcMain.handle('search:run', wrapHandler('search:run',
    async (_e, args: { id: number }) => {
      const db = getDb();
      const startedAt = Math.floor(Date.now() / 1000);
      const before = new SearchMatchesRepo(db).countBySearch(args.id);
      const summary = await runSearch(db, args.id, { user_id: 1 });
      const after = new SearchMatchesRepo(db).countBySearch(args.id);
      const search = new SearchesRepo(db).getById(args.id) ?? null;
      return {
        ...summary,
        new_match_rows: after - before,
        started_at: startedAt,
        search,
      };
    }));

  ipcMain.handle('research:forCompany', wrapHandler('research:forCompany',
    async (_e, args: { company_name: string; bypass_cache?: boolean }) => {
      const db = getDb();
      return companyResearch(args.company_name, { db, bypassCache: args.bypass_cache });
    }
  ));
}
