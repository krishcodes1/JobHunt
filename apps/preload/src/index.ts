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
  },
};

contextBridge.exposeInMainWorld('jobhunt', api);
export type JobHuntApi = typeof api;
