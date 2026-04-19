import { app, BrowserWindow } from 'electron';
import { createMainWindow } from './window';
import { registerIpcHandlers } from './ipc';
import { getDb } from './db/client';
import { closeAll } from './browser/runner';

app.whenReady().then(() => {
  const db = getDb();
  db.prepare(`INSERT OR IGNORE INTO users (id, name, email) VALUES (1, 'Me', 'me@local')`).run();
  registerIpcHandlers();
  createMainWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });
});

app.on('before-quit', async () => {
  await closeAll();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
