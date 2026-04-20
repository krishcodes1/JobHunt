import type { Page } from 'playwright';
import type { Classification } from '../agent/tools/classify-page';
import { waitFor } from './pause-registry';

export interface HandleCodeParams {
  page: Page;
  classification: Classification;
  application_id: number;
  domain: string;
  emitProgress: (stage: string, message: string, extras?: Record<string, unknown>) => void;
}

export async function handleCode(params: HandleCodeParams): Promise<void> {
  const { page, classification: c, application_id, domain, emitProgress } = params;

  emitProgress('needs_code', `Enter the code sent by ${domain}`, { domain });
  const { code } = await waitFor<{ code: string }>(application_id, 'code');

  if (c.fields.code_selector) await page.fill(c.fields.code_selector, code).catch(() => {});
  if (c.fields.submit_selector) {
    const nav = page.waitForNavigation({ timeout: 20_000 }).catch(() => null);
    await page.click(c.fields.submit_selector);
    await nav;
  }
}
