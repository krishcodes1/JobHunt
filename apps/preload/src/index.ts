import { contextBridge, ipcRenderer } from 'electron';

const api = {
  ping: () => ipcRenderer.invoke('ping'),
};

contextBridge.exposeInMainWorld('jobhunt', api);
export type JobHuntApi = typeof api;
