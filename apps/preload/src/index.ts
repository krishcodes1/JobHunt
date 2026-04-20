import { contextBridge, ipcRenderer } from 'electron';

const api = {
  ping: () => ipcRenderer.invoke('ping'),
  resume: {
    get: () => ipcRenderer.invoke('resume:get'),
    save: (data: { base_md: string; all_skills_md: string }) => ipcRenderer.invoke('resume:save', data),
    importFromFile: () => ipcRenderer.invoke('resume:importFromFile'),
  },
  enrich: {
    fromGithub: (username: string, token?: string | null) =>
      ipcRenderer.invoke('enrich:fromGithub', { username, token }),
    merge: (args: {
      base_md: string;
      suggestions: Array<{
        id: string;
        kind: 'section' | 'bullet';
        targetSection: 'Projects' | 'Experience' | 'Education' | 'Skills';
        insertionMode: 'append' | 'merge';
        markdown: string;
        sourceRef: string;
      }>;
      accepted_ids: string[];
    }) => ipcRenderer.invoke('enrich:merge', args),
  },
  profile: {
    get: () => ipcRenderer.invoke('profile:get'),
    save: (patch: Record<string, string>) => ipcRenderer.invoke('profile:save', patch),
  },
  job: {
    list: () => ipcRenderer.invoke('job:list'),
    apply: (url: string) => ipcRenderer.invoke('job:apply', { url }),
    updatePipeline: (args: { job_id: number; state: string; notes: string }) =>
      ipcRenderer.invoke('job:updatePipeline', args),
  },
  application: {
    getByJob: (job_id: number) => ipcRenderer.invoke('application:getByJob', { job_id }),
    openPdf: (path: string) => ipcRenderer.invoke('application:openPdf', { path }),
    submit: (application_id: number, manual_fills?: Array<{ selector: string; value: string }>) =>
      ipcRenderer.invoke('application:submit', { application_id, manual_fills }),
    updateCoverLetter: (args: { application_id: number; cover_letter_md: string }) =>
      ipcRenderer.invoke('application:updateCoverLetter', args),
  },
  applyContinue: {
    provideLogin: (args: { application_id: number; email: string; password: string; remember: boolean }) =>
      ipcRenderer.invoke('applyContinue:provideLogin', args),
    provideSignup: (args: { application_id: number; email: string; password: string }) =>
      ipcRenderer.invoke('applyContinue:provideSignup', args),
    provideCode: (args: { application_id: number; code: string }) =>
      ipcRenderer.invoke('applyContinue:provideCode', args),
    provideValidationFix: (args: {
      application_id: number;
      fills: Array<{ selector: string; value: string; field?: unknown }>;
    }) =>
      ipcRenderer.invoke('applyContinue:provideValidationFix', args),
    cancel: (args: { application_id: number; kind: 'login' | 'signup' | 'code' | 'validation_fix' }) =>
      ipcRenderer.invoke('applyContinue:cancel', args),
  },
  apply: {
    onProgress: (cb: (ev: { job_id: number; stage: string; message: string } & Record<string, unknown>) => void) => {
      const handler = (_e: unknown, data: { job_id: number; stage: string; message: string } & Record<string, unknown>) => cb(data);
      ipcRenderer.on('apply:progress', handler);
      return () => { ipcRenderer.removeListener('apply:progress', handler); };
    },
  },
  search: {
    list: () => ipcRenderer.invoke('search:list'),
    create: (args: { name: string; filters: unknown }) => ipcRenderer.invoke('search:create', args),
    update: (args: { id: number; name?: string; filters?: unknown }) => ipcRenderer.invoke('search:update', args),
    delete: (id: number) => ipcRenderer.invoke('search:delete', { id }),
    run: (id: number) => ipcRenderer.invoke('search:run', { id }),
  },
  research: {
    forCompany: (company_name: string, bypass_cache?: boolean) =>
      ipcRenderer.invoke('research:forCompany', { company_name, bypass_cache }),
  },
  interviewPrep: {
    generate: (args: { job_id: number; round_type: 'behavioral' | 'technical' | 'onsite' }) =>
      ipcRenderer.invoke('interviewPrep:generate', args),
    listByJob: (job_id: number) => ipcRenderer.invoke('interviewPrep:listByJob', { job_id }),
    get: (id: number) => ipcRenderer.invoke('interviewPrep:get', { id }),
  },
};

contextBridge.exposeInMainWorld('jobhunt', api);
export type JobHuntApi = typeof api;
