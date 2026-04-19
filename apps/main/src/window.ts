import { BrowserWindow } from 'electron';
import path from 'node:path';

export function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    webPreferences: {
      preload: path.join(__dirname, '../../preload/dist/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  if (process.env.NODE_ENV === 'development') {
    win.loadURL('http://localhost:5173');
    // DevTools no longer opens automatically. Toggle with Cmd+Opt+I (macOS)
    // or Ctrl+Shift+I (Windows/Linux), or set JOBHUNT_DEVTOOLS=1.
    if (process.env.JOBHUNT_DEVTOOLS === '1') {
      win.webContents.openDevTools({ mode: 'detach' });
    }
  } else {
    win.loadFile(path.join(__dirname, '../../renderer/dist/index.html'));
  }
  return win;
}
