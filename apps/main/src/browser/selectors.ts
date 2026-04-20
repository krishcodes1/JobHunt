import type { Page } from 'playwright';

/**
 * Is this string a plausibly-valid CSS selector we can pass to Playwright's
 * default engine? Playwright supports CSS + a few of its own extensions
 * (`text=`, `:has-text()`, `:has()`, etc.), but it rejects jQuery-style
 * pseudo-classes like `:contains()`. Claude's output sometimes uses those,
 * so we reject them before trying to click.
 *
 * This is a conservative check — it returns `false` for known bad patterns.
 * It doesn't try to validate every corner of CSS syntax.
 */
export function isLikelyValidCssSelector(selector: string): boolean {
  if (!selector || typeof selector !== 'string') return false;
  const trimmed = selector.trim();
  if (!trimmed) return false;
  if (/:contains\(/i.test(trimmed)) return false;
  if (/:eq\(/i.test(trimmed)) return false;
  if (/^\s*$/.test(trimmed)) return false;
  return true;
}

/**
 * Find a working selector on the page. Tries `preferred` first (if it looks
 * like valid CSS and matches something), then falls through to each entry
 * in `fallbacks`. Returns the first selector that matches a visible element,
 * or null if nothing matches.
 */
export async function findWorkingSelector(
  page: Page,
  preferred: string | null,
  fallbacks: string[],
  perTryTimeoutMs = 600,
): Promise<string | null> {
  const tryOne = async (sel: string): Promise<boolean> => {
    try {
      const handle = await page.locator(sel).first().elementHandle({ timeout: perTryTimeoutMs });
      return !!handle;
    } catch {
      return false;
    }
  };

  if (preferred && isLikelyValidCssSelector(preferred)) {
    if (await tryOne(preferred)) return preferred;
  }
  for (const sel of fallbacks) {
    if (await tryOne(sel)) return sel;
  }
  return null;
}

/** Common submit-button selectors, ordered from most- to least-specific. */
export const SUBMIT_BUTTON_FALLBACKS: string[] = [
  'button[type="submit"]',
  'input[type="submit"]',
  'button:has-text("Submit application")',
  'button:has-text("Submit Application")',
  'button:has-text("Apply now")',
  'button:has-text("Apply Now")',
  'button:has-text("Submit")',
  'button:has-text("Apply")',
];
