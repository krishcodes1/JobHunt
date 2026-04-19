import { chromium, BrowserContext, Page } from 'playwright';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

let contextInstance: BrowserContext | null = null;

function userDataDir(): string {
  // At Electron runtime, prefer the app's user data dir. In tests / outside Electron,
  // fall back to an OS temp dir so we don't need Electron loaded to import this module.
  try {
    const electron = require('electron');
    if (electron?.app?.getPath) return electron.app.getPath('userData');
  } catch {
    /* not in Electron */
  }
  return path.join(os.tmpdir(), 'jobhunt-dev-profile');
}

export async function getBrowserContext(): Promise<BrowserContext> {
  if (contextInstance) return contextInstance;
  const profileDir = path.join(userDataDir(), 'chromium-profile');
  fs.mkdirSync(profileDir, { recursive: true });
  const headless = process.env.JOBHUNT_HEADLESS === '1';
  contextInstance = await chromium.launchPersistentContext(profileDir, {
    headless,
    viewport: { width: 1366, height: 900 },
  });
  return contextInstance;
}

export async function openPage(url: string): Promise<Page> {
  const ctx = await getBrowserContext();
  const page = await ctx.newPage();
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 });
  return page;
}

export async function closeAll(): Promise<void> {
  await contextInstance?.close();
  contextInstance = null;
}
