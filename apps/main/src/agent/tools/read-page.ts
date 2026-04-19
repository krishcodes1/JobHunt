import { parseHTML } from 'linkedom';
import type { Page } from 'playwright';
import type { AgentToolDef } from '../session';

export interface ExtractedJob {
  title: string;
  company: string;
  jd_text: string;
}

/** Pure DOM-parse extractor. Heuristics-based; agent can refine if confidence low. */
export function extractJobFromDom(html: string): ExtractedJob {
  const { document } = parseHTML(html);
  const title =
    document.querySelector('h1')?.textContent?.trim() ||
    document.title.split('—')[0]?.trim() ||
    '';
  const company =
    document.querySelector('.company-name')?.textContent?.trim() ||
    document.title.split('—')[1]?.split('at')?.[1]?.trim() ||
    '';
  const body =
    document.querySelector('#content')?.textContent?.trim() ||
    document.body.textContent?.trim() ||
    '';
  return { title, company, jd_text: body };
}

/** Agent tool wrapper: navigates with Playwright, passes DOM to extractor. */
export function makeReadPageTool(getPage: (url: string) => Promise<Page>): AgentToolDef {
  return {
    name: 'read_page',
    description: 'Fetch a job posting URL and extract title, company, and job description text.',
    input_schema: {
      type: 'object',
      properties: { url: { type: 'string' } },
      required: ['url'],
    },
    handler: async ({ url }: { url: string }) => {
      const page = await getPage(url);
      const html = await page.content();
      return extractJobFromDom(html);
    },
  };
}
