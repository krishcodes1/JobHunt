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

/**
 * Default: headless. Phase 1a only needs a browser for JD extraction and
 * PDF rendering — neither requires user interaction. A visible browser
 * window is confusing and the user can close it, killing the context.
 * Set JOBHUNT_HEADFUL=1 to show the Chromium window (useful for debugging
 * or when Phase 1b's autofill needs manual login intervention).
 */
function shouldRunHeadless(): boolean {
  return process.env.JOBHUNT_HEADFUL !== '1';
}

export async function getBrowserContext(): Promise<BrowserContext> {
  if (contextPromise) return contextPromise;
  const thisPromise: Promise<BrowserContext> = (async () => {
    const profileDir = path.join(userDataDir(), 'chromium-profile');
    fs.mkdirSync(profileDir, { recursive: true });
    const ctx = await chromium.launchPersistentContext(profileDir, {
      headless: shouldRunHeadless(),
      viewport: { width: 1366, height: 900 },
    });
    // If the context dies out-of-band (window closed, browser crashed,
    // profile lock lost), invalidate the cache so the next caller
    // launches fresh instead of hitting "Target page, context or browser
    // has been closed."
    ctx.once('close', () => {
      if (contextPromise === thisPromise) {
        contextPromise = null;
      }
    });
    return ctx;
  })();
  contextPromise = thisPromise;
  return thisPromise;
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
