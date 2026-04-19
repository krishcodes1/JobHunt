import { chromium, BrowserContext, Page } from 'playwright';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

let contextPromise: Promise<BrowserContext> | null = null;

function userDataDir(): string {
  try {
    const electron = require('electron');
    if (electron?.app?.getPath) return electron.app.getPath('userData');
  } catch { /* not in Electron */ }
  return path.join(os.tmpdir(), 'jobhunt-dev-profile');
}

export async function getBrowserContext(): Promise<BrowserContext> {
  if (contextPromise) return contextPromise;
  contextPromise = (async () => {
    const profileDir = path.join(userDataDir(), 'chromium-profile');
    fs.mkdirSync(profileDir, { recursive: true });
    const headless = process.env.JOBHUNT_HEADLESS === '1';
    return chromium.launchPersistentContext(profileDir, {
      headless,
      viewport: { width: 1366, height: 900 },
    });
  })();
  return contextPromise;
}

export async function openPage(url: string): Promise<Page> {
  const ctx = await getBrowserContext();
  const page = await ctx.newPage();
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  return page;
}

export async function closeAll(): Promise<void> {
  const pending = contextPromise;
  contextPromise = null;
  if (!pending) return;
  try {
    const ctx = await pending.catch(() => null);
    await ctx?.close();
  } catch { /* ignore close errors */ }
}
