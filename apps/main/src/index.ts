import { app, BrowserWindow, protocol, net } from 'electron';
import { pathToFileURL } from 'node:url';
import { createMainWindow } from './window';
import { registerIpcHandlers } from './ipc';
import { getDb } from './db/client';
import { closeAll } from './browser/runner';

/**
 * Register a custom `jh-file://` scheme that serves local files through
 * Electron's net.fetch. In dev mode the renderer is loaded from
 * http://localhost:5173 and Chromium refuses to load raw `file://` URLs as
 * images due to origin mismatch. A privileged custom scheme bypasses that
 * without opening up webSecurity globally.
 *
 * Usage from the renderer: <img src={`jh-file://${absolutePath}`}>.
 *
 * MUST be called BEFORE app.whenReady().
 */
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'jh-file',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      bypassCSP: true,
      stream: true,
    },
  },
]);

app.whenReady().then(() => {
  // Handle jh-file://<absolute-path> by mapping it to a file:// URL that
  // net.fetch can stream from disk.
  protocol.handle('jh-file', (request) => {
    const withoutScheme = request.url.replace(/^jh-file:\/\//, '');
    const decoded = decodeURIComponent(withoutScheme);
    // Support both jh-file:///abs/path and jh-file://abs/path shapes.
    const absPath = decoded.startsWith('/') ? decoded : `/${decoded}`;
    return net.fetch(pathToFileURL(absPath).toString());
  });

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
