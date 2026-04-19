import { marked } from 'marked';
import type { BrowserContext } from 'playwright';
import path from 'node:path';
import fs from 'node:fs/promises';

const ATS_CSS = `
  body { font-family: 'Helvetica', 'Arial', sans-serif; font-size: 11pt;
         color: #111; max-width: 7.5in; margin: 0.5in auto; line-height: 1.35; }
  h1 { font-size: 18pt; margin: 0 0 4px; }
  h2 { font-size: 13pt; border-bottom: 1px solid #999; padding-bottom: 2px; margin-top: 16px; }
  h3 { font-size: 11pt; margin: 8px 0 2px; }
  ul { margin: 4px 0 8px 20px; padding: 0; }
  li { margin: 2px 0; }
  p { margin: 4px 0; }
`;

/** Pure function: convert tailored Markdown to ATS-friendly HTML. */
export function renderResumeHtml(md: string): string {
  const body = marked.parse(md, { async: false }) as string;
  return `<!doctype html><html><head><meta charset="utf-8">
<style>${ATS_CSS}</style></head><body>${body}</body></html>`;
}

/** Uses Playwright to print HTML to PDF. Returns absolute PDF path. */
export async function renderResumePdf(
  context: BrowserContext, tailoredMd: string, outPath: string
): Promise<string> {
  const html = renderResumeHtml(tailoredMd);
  const page = await context.newPage();
  try {
    await page.setContent(html, { waitUntil: 'domcontentloaded' });
    await fs.mkdir(path.dirname(outPath), { recursive: true });
    await page.pdf({
      path: outPath,
      format: 'Letter',
      margin: { top: '0.5in', bottom: '0.5in', left: '0.5in', right: '0.5in' },
      printBackground: false,
    });
  } finally {
    await page.close().catch(() => { /* ignore close errors */ });
  }
  return outPath;
}
