import { contextBridge, ipcRenderer } from 'electron';

const api = {
  ping: () => ipcRenderer.invoke('ping'),
  resume: {
    get: () => ipcRenderer.invoke('resume:get'),
    save: (data: { base_md: string; all_skills_md: string }) => ipcRenderer.invoke('resume:save', data),
    importFromFile: () => ipcRenderer.invoke('resume:importFromFile'),
  },
  profile: {
    get: () => ipcRenderer.invoke('profile:get'),
    save: (patch: Record<string, string>) => ipcRenderer.invoke('profile:save', patch),
  },
  job: {
    list: () => ipcRenderer.invoke('job:list'),
    apply: (url: string) => ipcRenderer.invoke('job:apply', { url }),
  },
  application: {
    getByJob: (job_id: number) => ipcRenderer.invoke('application:getByJob', { job_id }),
    openPdf: (path: string) => ipcRenderer.invoke('application:openPdf', { path }),
    submit: (application_id: number, manual_fills?: Array<{ selector: string; value: string }>) =>
      ipcRenderer.invoke('application:submit', { application_id, manual_fills }),
  },
  apply: {
    onProgress: (cb: (ev: { job_id: number; stage: string; message: string }) => void) => {
      const handler = (_e: unknown, data: { job_id: number; stage: string; message: string }) => cb(data);
      ipcRenderer.on('apply:progress', handler);
      return () => { ipcRenderer.removeListener('apply:progress', handler); };
    },
  },
};

contextBridge.exposeInMainWorld('jobhunt', api);
export type JobHuntApi = typeof api;
