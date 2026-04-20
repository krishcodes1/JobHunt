import type { Page } from 'playwright';
import { parseHTML } from 'linkedom';

export interface ValidationErrorField {
  /** Human-readable label pulled from the <label>, aria-label, or name. */
  label: string;
  /** CSS selector the main process can fill. Prefers `#id`, falls back to `[name="..."]`. */
  selector: string;
  /** The error message text near the input (e.g. "This field is required"). */
  errorMessage: string;
  /**
   * Loose input type. Not an exhaustive list — just enough for the renderer
   * to pick between a <select>, <textarea>, or <input type="text"> in the
   * ValidationFixModal.
   *
   * `combobox` covers react-select / Headless UI / any custom div+listbox
   * implementation. The renderer treats it identically to `select` (shows a
   * native <select>), but the write-side uses `comboboxOpener` to click the
   * real widget and pick an option by visible text.
   */
  type: 'text' | 'email' | 'tel' | 'url' | 'textarea' | 'select' | 'combobox' | 'file' | 'checkbox' | 'radio' | 'other';
  /** Only present for selects, comboboxes, and radios — the option texts the user can choose from. */
  options?: string[];
  /**
   * For `radio` and `combobox`: per-option selectors so retrySubmit knows WHICH
   * option to click. Indices align 1:1 with `options[]`. Absent for native
   * select.
   *
   * Radios: selectors target the specific `input[type=radio]` for each option.
   * Combobox: populated only when we could open the menu and capture the
   * listbox items; entries are ephemeral (the listbox re-renders per click),
   * so retrySubmit uses them as a hint but still searches by text.
   */
  optionSelectors?: string[];
  /**
   * For `combobox` only: the click target that opens the listbox menu.
   * retrySubmit clicks this first, waits for `[role="option"]`, then picks
   * the option whose text matches the user's chosen value.
   */
  comboboxOpener?: string;
}

/**
 * Regex used to flag an element as "likely error-ish" by its class list.
 *
 * `error|invalid|required-field|field__error|input--error`
 *
 * These patterns cover the common style of ATS-generated markup:
 *   - Greenhouse: `.field__error`, `.input--error`
 *   - Lever: `.error`, `.invalid`
 *   - Workday / generic: `aria-invalid="true"`, `.required-field`
 */
const ERROR_CLASS_RE = /error|invalid|required-field|field__error|input--error/i;

/**
 * Visible text near an input that indicates a validation error. Matched
 * case-insensitively against the element's trimmed textContent.
 */
const ERROR_TEXT_RE = /^(this field is required|please (select|fix|enter|choose|provide|answer|complete)|required|must .*(fill|enter|select|provide))/i;

/**
 * In-page browser-side scanner. We `page.evaluate` this function so we have
 * access to the live rendered DOM + computed styles. Returns a minimal object
 * shape; the caller promotes it to `ValidationErrorField[]`.
 *
 * NOTE: This function is serialized by Playwright — it MUST NOT reference any
 * outer-scope variables. Pass regex sources as strings and rebuild inside.
 */
interface RawError {
  label: string;
  selector: string;
  errorMessage: string;
  type: ValidationErrorField['type'];
  options?: string[];
  optionSelectors?: string[];
  comboboxOpener?: string;
}

/**
 * Scan the live Playwright page for validation-error markers and return a
 * list of problem fields. Returns an empty array if none are found.
 *
 * We look for:
 *   1. `[aria-invalid="true"]` inputs.
 *   2. Elements with classes matching `error|invalid|required-field|...`
 *      that contain or are siblings of an input.
 *   3. Visible text matching "This field is required" / "Please select" /
 *      "Required" immediately adjacent to an input.
 *
 * For each flagged input we find its human label (prefer <label>, then
 * aria-label, then name), its error message (the text of the error node or
 * the matched pattern), its CSS selector, and a coarse type.
 *
 * Greenhouse-specific: `.field__error` wrapped around the input's container
 * is the primary signal on that ATS.
 */
export async function extractValidationErrors(page: Page): Promise<ValidationErrorField[]> {
  const classRe = ERROR_CLASS_RE.source;
  const textRe = ERROR_TEXT_RE.source;
  const raws = await page.evaluate(
    ({ classRe, textRe }) => {
      const classRegex = new RegExp(classRe, 'i');
      const textRegex = new RegExp(textRe, 'i');

      const results: RawError[] = [];
      const seen = new Set<Element>();
      // Set of radio-group names we've already consumed so a radio pair
      // (two inputs[type=radio] flagged together) doesn't produce two fields.
      const consumedRadioNames = new Set<string>();

      // ---------------------------------------------------------------
      // Helpers — all defined inline (no outer-scope closure).
      // ---------------------------------------------------------------
      function isVisible(el: Element): boolean {
        const node = el as HTMLElement;
        if (!node || !node.getClientRects) return true;
        const rects = node.getClientRects();
        if (!rects || rects.length === 0) return false;
        const style = (window as any).getComputedStyle ? (window as any).getComputedStyle(node) : null;
        if (!style) return true;
        if (style.display === 'none') return false;
        if (style.visibility === 'hidden') return false;
        return true;
      }

      function labelOf(input: HTMLElement): string {
        const id = input.getAttribute('id');
        if (id) {
          const ext = document.querySelector(`label[for="${CSS.escape(id)}"]`);
          if (ext && ext.textContent) return ext.textContent.replace(/\s+/g, ' ').trim();
        }
        let parent: Element | null = input.parentElement;
        while (parent) {
          if (parent.tagName && parent.tagName.toLowerCase() === 'label') {
            return (parent.textContent || '').replace(/\s+/g, ' ').trim();
          }
          parent = parent.parentElement;
        }
        const aria = input.getAttribute('aria-label');
        if (aria) return aria.trim();
        const labelledBy = input.getAttribute('aria-labelledby');
        if (labelledBy) {
          const labelNode = document.getElementById(labelledBy);
          if (labelNode && labelNode.textContent) return labelNode.textContent.replace(/\s+/g, ' ').trim();
        }
        const name = input.getAttribute('name') || input.getAttribute('id') || '';
        return name;
      }

      function selectorFor(input: HTMLElement): string {
        const id = input.getAttribute('id');
        if (id) return `#${CSS.escape(id)}`;
        const name = input.getAttribute('name');
        if (name) {
          const escaped = name.replace(/"/g, '\\"');
          return `[name="${escaped}"]`;
        }
        return '';
      }

      function typeOf(input: HTMLElement): ValidationErrorField['type'] {
        const tag = input.tagName.toLowerCase();
        if (tag === 'textarea') return 'textarea';
        if (tag === 'select') return 'select';
        const t = (input.getAttribute('type') || '').toLowerCase();
        if (t === 'text' || t === 'email' || t === 'tel' || t === 'url') return t;
        if (t === 'file') return 'file';
        if (t === 'checkbox') return 'checkbox';
        if (t === 'radio') return 'radio';
        return 'other';
      }

      function optionsOf(input: HTMLElement): string[] | undefined {
        if (input.tagName.toLowerCase() !== 'select') return undefined;
        const opts = Array.from(input.querySelectorAll('option'))
          .map(o => (o.textContent || '').trim())
          .filter(Boolean);
        return opts.length > 0 ? opts : undefined;
      }

      /**
       * Given a candidate input + an error-ish marker, record a problem
       * field (de-duped by input). The marker supplies the error text.
       */
      function addField(input: HTMLElement, errorText: string): void {
        if (seen.has(input)) return;
        // Hidden <input>s back combobox widgets — they should NEVER be
        // emitted as standalone fields. The combobox passes handle them.
        const t = (input.getAttribute('type') || '').toLowerCase();
        if (t === 'hidden') return;
        const sel = selectorFor(input);
        if (!sel) return; // Can't target without id/name.
        if (!isVisible(input)) return;
        seen.add(input);
        const field: RawError = {
          label: labelOf(input) || 'Unnamed field',
          selector: sel,
          errorMessage: (errorText || 'This field is required').replace(/\s+/g, ' ').trim(),
          type: typeOf(input),
        };
        const opts = optionsOf(input);
        if (opts) field.options = opts;
        results.push(field);
      }

      /**
       * One entry per radio group (shared `name`), not one per radio. Visits
       * all radios with the same name, builds the option labels + per-option
       * selectors.
       */
      function addRadioGroup(radio: HTMLElement, errorText: string): void {
        const name = radio.getAttribute('name');
        if (!name) return;
        if (consumedRadioNames.has(name)) return;
        consumedRadioNames.add(name);
        const escName = name.replace(/"/g, '\\"');
        const radios = Array.from(
          document.querySelectorAll(`input[type="radio"][name="${escName}"]`)
        ) as HTMLElement[];
        if (radios.length === 0) return;
        // Mark every group member as seen so later passes don't re-add.
        for (const r of radios) seen.add(r);

        const options: string[] = [];
        const optionSelectors: string[] = [];
        for (const r of radios) {
          options.push(radioLabelOf(r));
          optionSelectors.push(radioSelectorFor(r, name));
        }
        // Prefer the fieldset's <legend> for the group label.
        const legend = findGroupLegend(radio);
        const fallbackLabel = labelOf(radio) || name;
        const field: RawError = {
          label: legend || fallbackLabel,
          selector: `[name="${escName}"]`,
          errorMessage: (errorText || 'This field is required').replace(/\s+/g, ' ').trim(),
          type: 'radio',
          options,
          optionSelectors,
        };
        results.push(field);
      }

      /**
       * Record a combobox field. Options + optionSelectors are NOT populated
       * here — they'd require opening the menu, which can only be done
       * out-of-evaluate (see extractValidationErrors for the enrichment step).
       */
      function addCombobox(combobox: HTMLElement, errorText: string): void {
        if (seen.has(combobox)) return;
        seen.add(combobox);
        const opener = comboboxOpenerSelector(combobox);
        if (!opener) return;
        // Primary selector tries to prefer the hidden <input>'s id/name so
        // retrySubmit's `applyFills` dispatcher can identify the field by the
        // same selector the initial extractor produced. Falls back to the
        // opener if no hidden input is present.
        const hidden = findHiddenInputNear(combobox);
        const primary = hidden ? selectorFor(hidden) : opener;
        const field: RawError = {
          label: comboboxLabelOf(combobox) || 'Unnamed field',
          selector: primary || opener,
          errorMessage: (errorText || 'This field is required').replace(/\s+/g, ' ').trim(),
          type: 'combobox',
          comboboxOpener: opener,
        };
        results.push(field);
      }

      // ---------------------------------------------------------------
      // Pass 1: explicit `[aria-invalid="true"]` inputs (including comboboxes).
      // ---------------------------------------------------------------
      const ariaInvalid = Array.from(document.querySelectorAll(
        'input[aria-invalid="true"], textarea[aria-invalid="true"], select[aria-invalid="true"], [role="combobox"][aria-invalid="true"], [aria-haspopup="listbox"][aria-invalid="true"]'
      )) as HTMLElement[];
      for (const input of ariaInvalid) {
        // Try to read a nearby error node for the message.
        const msg = findErrorNearby(input) || 'This field is required';
        // Radios get special group handling.
        if ((input.getAttribute('type') || '').toLowerCase() === 'radio') {
          addRadioGroup(input, msg);
          continue;
        }
        // Comboboxes also get special handling (no native <option> to scrape).
        if (isCombobox(input)) {
          addCombobox(input, msg);
          continue;
        }
        addField(input, msg);
      }

      // ---------------------------------------------------------------
      // Pass 2: nodes whose class matches the error regex.
      // We treat the matched node as an "error marker" and link it to its
      // nearest input (inside the same field wrapper or the preceding
      // sibling's input).
      // ---------------------------------------------------------------
      const all = Array.from(document.querySelectorAll('[class]')) as HTMLElement[];
      for (const node of all) {
        const cls = node.getAttribute('class') || '';
        if (!classRegex.test(cls)) continue;
        // Avoid treating the form itself or body as an error marker.
        const tag = node.tagName.toLowerCase();
        if (tag === 'form' || tag === 'body' || tag === 'html') continue;
        // Try to find a combobox in the marker first — react-select wraps its
        // combobox div several levels deep inside the error wrapper. If we
        // fall through to `findInputForErrorMarker` we'd pick up the hidden
        // native <input> and miss the combobox entirely.
        const combobox = findComboboxForMarker(node);
        if (combobox) {
          const msg = node === combobox
            ? (findSiblingErrorText(node) || 'This field is required')
            : ((node.textContent || '').replace(/\s+/g, ' ').trim() || 'This field is required');
          addCombobox(combobox, msg);
          continue;
        }
        const input = findInputForErrorMarker(node);
        if (!input) continue;
        const isInputMarker = input === node;
        let msg: string;
        if (isInputMarker) {
          msg = findSiblingErrorText(node) || 'This field is required';
        } else {
          msg = (node.textContent || '').replace(/\s+/g, ' ').trim() || 'This field is required';
        }
        // Radio inputs → one field per group.
        if ((input.getAttribute('type') || '').toLowerCase() === 'radio') {
          addRadioGroup(input, msg);
          continue;
        }
        addField(input, msg);
      }

      // ---------------------------------------------------------------
      // Pass 3: visible text nodes that literally say the field is required.
      // This catches sites that ship plain markup with no class hints.
      // ---------------------------------------------------------------
      const textCandidates = Array.from(document.querySelectorAll('span, div, p, small, em, strong, label')) as HTMLElement[];
      for (const node of textCandidates) {
        // Only leaf-ish nodes (no child elements, or only a single icon <svg>).
        const hasElementChildren = Array.from(node.children).some(c => {
          const tag = (c as HTMLElement).tagName.toLowerCase();
          return tag !== 'svg' && tag !== 'i';
        });
        if (hasElementChildren) continue;
        const txt = (node.textContent || '').replace(/\s+/g, ' ').trim();
        if (!txt || txt.length > 120) continue;
        if (!textRegex.test(txt)) continue;
        const input = findInputForErrorMarker(node);
        if (input) addField(input, txt);
      }

      return results;

      // ---------------------------------------------------------------
      // Helpers that need to be declared BELOW `return` in source order
      // would trip TS/Playwright. Declare as function statements (hoisted).
      // ---------------------------------------------------------------
      function findInputForErrorMarker(marker: Element): HTMLElement | null {
        const tagSelf = marker.tagName.toLowerCase();
        if (tagSelf === 'input' || tagSelf === 'textarea' || tagSelf === 'select') {
          return marker as HTMLElement;
        }
        // (a) Descendant of the marker itself.
        const own = marker.querySelector('input, textarea, select') as HTMLElement | null;
        if (own) return own;
        // (b) Walk up, checking siblings at each level — NOT a blanket
        // ancestor query (that would pick the FIRST input on the form).
        let cursor: Element | null = marker;
        for (let hops = 0; cursor && hops < 3; hops++) {
          let prev: Element | null = cursor.previousElementSibling;
          while (prev) {
            const t = prev.tagName.toLowerCase();
            if (t === 'input' || t === 'textarea' || t === 'select') return prev as HTMLElement;
            const nested = prev.querySelector('input, textarea, select') as HTMLElement | null;
            if (nested) return nested;
            prev = prev.previousElementSibling;
          }
          let next: Element | null = cursor.nextElementSibling;
          while (next) {
            const t = next.tagName.toLowerCase();
            if (t === 'input' || t === 'textarea' || t === 'select') return next as HTMLElement;
            const nested = next.querySelector('input, textarea, select') as HTMLElement | null;
            if (nested) return nested;
            next = next.nextElementSibling;
          }
          cursor = cursor.parentElement;
        }
        return null;
      }

      function findSiblingErrorText(input: Element): string | null {
        const scan = (el: Element | null): string | null => {
          let n = 0;
          while (el && n < 5) {
            const cls = (el as Element).getAttribute?.('class') || '';
            const txt = (el.textContent || '').replace(/\s+/g, ' ').trim();
            if (txt && txt.length < 200 && (classRegex.test(cls) || textRegex.test(txt))) {
              return txt;
            }
            el = (el as Element).nextElementSibling as Element | null;
            n += 1;
          }
          return null;
        };
        const fromNext = scan(input.nextElementSibling as Element | null);
        if (fromNext) return fromNext;
        const parent = input.parentElement;
        if (parent) {
          const selfText = (input.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase();
          const fromParent = scan(parent.firstElementChild as Element | null);
          if (fromParent && fromParent.toLowerCase() !== selfText) return fromParent;
        }
        return null;
      }

      function findErrorNearby(input: HTMLElement): string | null {
        // Look at following siblings + siblings of parent wrapper.
        let sib: Element | null = input.nextElementSibling;
        for (let i = 0; sib && i < 3; i++, sib = sib.nextElementSibling) {
          const cls = sib.getAttribute('class') || '';
          if (classRegex.test(cls)) {
            const t = (sib.textContent || '').replace(/\s+/g, ' ').trim();
            if (t) return t;
          }
          const t = (sib.textContent || '').replace(/\s+/g, ' ').trim();
          if (t && textRegex.test(t)) return t;
        }
        // Check parent's class + any error sibling.
        const parent = input.parentElement;
        if (parent) {
          const pcls = parent.getAttribute('class') || '';
          if (classRegex.test(pcls)) {
            const child = parent.querySelector(
              [
                '.field__error',
                '.input--error',
                '.error',
                '[class*="error" i]',
                '[class*="invalid" i]',
              ].join(', ')
            );
            if (child && child.textContent) return child.textContent.replace(/\s+/g, ' ').trim();
          }
        }
        return null;
      }

      /** Text label for a single radio input (its <label> parent or <label for=>). */
      function radioLabelOf(radio: HTMLElement): string {
        const id = radio.getAttribute('id');
        if (id) {
          const ext = document.querySelector(`label[for="${CSS.escape(id)}"]`);
          if (ext && ext.textContent) {
            const t = ext.textContent.replace(/\s+/g, ' ').trim();
            if (t) return t;
          }
        }
        const parent = radio.parentElement;
        if (parent && parent.tagName.toLowerCase() === 'label') {
          // Strip nested input's own text (radios render as blank, but be safe).
          const t = (parent.textContent || '').replace(/\s+/g, ' ').trim();
          if (t) return t;
        }
        const aria = radio.getAttribute('aria-label');
        if (aria) return aria.trim();
        const val = radio.getAttribute('value');
        return val && val.trim() ? val.trim() : 'Option';
      }

      /** Per-radio selector: id when available, else `[name][value]`. */
      function radioSelectorFor(radio: HTMLElement, name: string): string {
        const id = radio.getAttribute('id');
        if (id) return `#${CSS.escape(id)}`;
        const val = radio.getAttribute('value') ?? '';
        const escName = name.replace(/"/g, '\\"');
        const escVal = val.replace(/"/g, '\\"');
        return `input[type="radio"][name="${escName}"][value="${escVal}"]`;
      }

      /** Walk up to find a <fieldset><legend>…</legend> that scopes this radio. */
      function findGroupLegend(radio: HTMLElement): string | null {
        let p: Element | null = radio.parentElement;
        for (let hops = 0; p && hops < 6; hops++, p = p.parentElement) {
          if (p.tagName.toLowerCase() === 'fieldset') {
            const legend = p.querySelector('legend');
            if (legend && legend.textContent) {
              const t = legend.textContent.replace(/\s+/g, ' ').trim();
              if (t) return t;
            }
          }
        }
        // aria-labelledby on a wrapping div also counts.
        let q: Element | null = radio.parentElement;
        for (let hops = 0; q && hops < 4; hops++, q = q.parentElement) {
          const ref = q.getAttribute?.('aria-labelledby');
          if (ref) {
            const node = document.getElementById(ref);
            if (node && node.textContent) {
              const t = node.textContent.replace(/\s+/g, ' ').trim();
              if (t) return t;
            }
          }
        }
        return null;
      }

      function isCombobox(el: HTMLElement): boolean {
        const role = (el.getAttribute('role') || '').toLowerCase();
        if (role === 'combobox') return true;
        const hasPop = (el.getAttribute('aria-haspopup') || '').toLowerCase();
        if (hasPop === 'listbox') return true;
        return false;
      }

      /**
       * Search within/near an error marker for a combobox widget. Returns the
       * combobox element itself (the one to click to open the listbox), or
       * null if the marker doesn't wrap one.
       */
      function findComboboxForMarker(marker: Element): HTMLElement | null {
        // Self
        if (marker instanceof HTMLElement && isCombobox(marker)) return marker;
        // Descendant
        const inside = marker.querySelector('[role="combobox"], [aria-haspopup="listbox"]') as HTMLElement | null;
        if (inside) return inside;
        // Same wrapper (walk up one/two levels, search)
        let cursor: Element | null = marker.parentElement;
        for (let hops = 0; cursor && hops < 3; hops++, cursor = cursor.parentElement) {
          const nearby = cursor.querySelector('[role="combobox"], [aria-haspopup="listbox"]') as HTMLElement | null;
          if (nearby) return nearby;
        }
        return null;
      }

      /** CSS selector that, when clicked, opens the combobox's listbox. */
      function comboboxOpenerSelector(combobox: HTMLElement): string {
        const id = combobox.getAttribute('id');
        if (id) return `#${CSS.escape(id)}`;
        // Try a parent with an id (react-select's outer wrapper).
        let p: Element | null = combobox.parentElement;
        for (let hops = 0; p && hops < 3; hops++, p = p.parentElement) {
          const pid = p.getAttribute('id');
          if (pid) return `#${CSS.escape(pid)}`;
        }
        // Last resort: name attribute on the hidden input we can locate.
        const hidden = findHiddenInputNear(combobox);
        if (hidden) {
          const name = hidden.getAttribute('name');
          if (name) {
            const esc = name.replace(/"/g, '\\"');
            return `[name="${esc}"] ~ [role="combobox"], [role="combobox"]:has(+ [name="${esc}"])`;
          }
        }
        return '';
      }

      /** Try to find the hidden <input> that backs a combobox (for form submission). */
      function findHiddenInputNear(combobox: HTMLElement): HTMLElement | null {
        // Ascend to a plausible wrapper.
        let wrapper: Element | null = combobox.parentElement;
        for (let hops = 0; wrapper && hops < 4; hops++, wrapper = wrapper.parentElement) {
          const hidden = wrapper.querySelector('input[type="hidden"][name], input[aria-hidden="true"][name]') as HTMLElement | null;
          if (hidden) return hidden;
        }
        return null;
      }

      /** Prefer `aria-labelledby` or a same-wrapper <label> for the combobox label. */
      function comboboxLabelOf(combobox: HTMLElement): string {
        const labelledBy = combobox.getAttribute('aria-labelledby');
        if (labelledBy) {
          // May be space-separated id list.
          const parts = labelledBy.split(/\s+/).filter(Boolean);
          const texts: string[] = [];
          for (const p of parts) {
            const n = document.getElementById(p);
            if (n && n.textContent) texts.push(n.textContent.replace(/\s+/g, ' ').trim());
          }
          const joined = texts.join(' ').trim();
          if (joined) return joined;
        }
        const aria = combobox.getAttribute('aria-label');
        if (aria) return aria.trim();
        // Wrapper label.
        let p: Element | null = combobox.parentElement;
        for (let hops = 0; p && hops < 4; hops++, p = p.parentElement) {
          const lbl = p.querySelector('label');
          if (lbl && lbl.textContent) {
            const t = lbl.textContent.replace(/\s+/g, ' ').trim();
            if (t) return t;
          }
        }
        const hidden = findHiddenInputNear(combobox);
        if (hidden) {
          const n = hidden.getAttribute('name');
          if (n) return n;
        }
        return '';
      }
    },
    { classRe, textRe },
  );

  // ------------------------------------------------------------------
  // Enrichment pass: for each combobox, click to open the listbox and
  // scrape `[role="option"]` elements. Wrap in try/catch per field — a
  // broken combobox must not break the rest.
  // ------------------------------------------------------------------
  for (const raw of raws) {
    if (raw.type !== 'combobox' || !raw.comboboxOpener) continue;
    try {
      const opts = await snapshotComboboxOptions(page, raw.comboboxOpener);
      if (opts && opts.length > 0) {
        raw.options = opts;
      }
    } catch (err) {
      // Log and skip; modal falls back to a text input.
      console.error('[validation] combobox snapshot failed', raw.comboboxOpener, err);
    }
  }

  return raws as ValidationErrorField[];
}

/**
 * Click the combobox opener, wait for the listbox to render, snapshot each
 * `[role="option"]`'s text, then close the menu with Escape. Called once per
 * combobox from `extractValidationErrors`. Always tries to close the menu
 * before returning so a dangling open dropdown doesn't swallow other clicks.
 */
async function snapshotComboboxOptions(page: Page, openerSelector: string): Promise<string[] | null> {
  const opener = page.locator(openerSelector).first();
  if ((await opener.count().catch(() => 0)) === 0) return null;
  try {
    await opener.click({ timeout: 1000 });
  } catch {
    // Clicks can fail on non-interactable elements; bail quietly.
    return null;
  }
  // Wait briefly for options to populate inside *any* open listbox.
  let opts: string[] = [];
  try {
    await page.waitForSelector('[role="option"]', { state: 'visible', timeout: 1000 });
    opts = await page.$$eval('[role="option"]', nodes =>
      nodes.map(n => (n.textContent || '').replace(/\s+/g, ' ').trim()).filter(Boolean)
    );
  } catch {
    opts = [];
  } finally {
    // Try Escape. If that doesn't work, click a safe corner.
    try { await page.keyboard.press('Escape'); } catch { /* ignore */ }
    const stillOpen = await opener.getAttribute('aria-expanded').catch(() => null);
    if (stillOpen === 'true') {
      try { await page.keyboard.press('Escape'); } catch { /* ignore */ }
    }
  }
  return opts;
}

/**
 * Pure variant of the scanner that works on an HTML string using linkedom.
 * Used by unit tests (no live page available). The DOM shape in linkedom is
 * simpler than a real browser's — no CSS/`getComputedStyle`, so the visibility
 * check is skipped.
 */
export function extractValidationErrorsFromHtml(html: string): ValidationErrorField[] {
  const { document } = parseHTML(html);
  const classRegex = ERROR_CLASS_RE;
  const textRegex = ERROR_TEXT_RE;
  const results: ValidationErrorField[] = [];
  const seen = new Set<Element>();

  function cssEscape(id: string): string {
    return id.replace(/([^\w-])/g, '\\$1');
  }

  function labelOf(input: Element): string {
    const id = input.getAttribute('id');
    if (id) {
      const ext = document.querySelector(`label[for="${id}"]`);
      if (ext && ext.textContent) return ext.textContent.replace(/\s+/g, ' ').trim();
    }
    let parent: Element | null = input.parentElement;
    while (parent) {
      if (parent.tagName && parent.tagName.toLowerCase() === 'label') {
        return (parent.textContent || '').replace(/\s+/g, ' ').trim();
      }
      parent = parent.parentElement;
    }
    const aria = input.getAttribute('aria-label');
    if (aria) return aria.trim();
    return input.getAttribute('name') || input.getAttribute('id') || 'Unnamed field';
  }

  function selectorFor(input: Element): string {
    const id = input.getAttribute('id');
    if (id) return `#${cssEscape(id)}`;
    const name = input.getAttribute('name');
    if (name) return `[name="${name.replace(/"/g, '\\"')}"]`;
    return '';
  }

  function typeOf(input: Element): ValidationErrorField['type'] {
    const tag = input.tagName.toLowerCase();
    if (tag === 'textarea') return 'textarea';
    if (tag === 'select') return 'select';
    const t = (input.getAttribute('type') || '').toLowerCase();
    if (t === 'text' || t === 'email' || t === 'tel' || t === 'url') return t as any;
    if (t === 'file') return 'file';
    if (t === 'checkbox') return 'checkbox';
    if (t === 'radio') return 'radio';
    return 'other';
  }

  function optionsOf(input: Element): string[] | undefined {
    if (input.tagName.toLowerCase() !== 'select') return undefined;
    const opts = Array.from(input.querySelectorAll('option'))
      .map((o: any) => (o.textContent || '').trim())
      .filter(Boolean);
    return opts.length > 0 ? opts : undefined;
  }

  function addField(input: Element, errorText: string): void {
    if (seen.has(input)) return;
    // Hidden <input>s back combobox widgets — we should NOT emit them as
    // standalone fields. The combobox-aware passes already handle them.
    const t = (input.getAttribute('type') || '').toLowerCase();
    if (t === 'hidden') return;
    const sel = selectorFor(input);
    if (!sel) return;
    seen.add(input);
    const field: ValidationErrorField = {
      label: labelOf(input) || 'Unnamed field',
      selector: sel,
      errorMessage: (errorText || 'This field is required').replace(/\s+/g, ' ').trim(),
      type: typeOf(input),
    };
    const opts = optionsOf(input);
    if (opts) field.options = opts;
    results.push(field);
  }

  // Dedupe radio groups by shared `name` so we emit ONE field per group.
  const consumedRadioNames = new Set<string>();

  /** Emit one field per radio group: walks `input[name=X]`, collects labels + per-option selectors. */
  function addRadioGroup(radio: Element, errorText: string): void {
    const name = radio.getAttribute('name');
    if (!name) return;
    if (consumedRadioNames.has(name)) return;
    consumedRadioNames.add(name);
    const escName = name.replace(/"/g, '\\"');
    const radios = Array.from(
      document.querySelectorAll(`input[type="radio"][name="${escName}"]`)
    ) as Element[];
    if (radios.length === 0) return;
    for (const r of radios) seen.add(r);
    const options: string[] = [];
    const optionSelectors: string[] = [];
    for (const r of radios) {
      options.push(radioLabelOf(r));
      optionSelectors.push(radioSelectorFor(r, name));
    }
    const legend = findGroupLegend(radio);
    const fallbackLabel = labelOf(radio) || name;
    results.push({
      label: legend || fallbackLabel,
      selector: `[name="${escName}"]`,
      errorMessage: (errorText || 'This field is required').replace(/\s+/g, ' ').trim(),
      type: 'radio',
      options,
      optionSelectors,
    });
  }

  /**
   * Emit a combobox field. Without a live page we can't open the listbox,
   * so `options` is populated ONLY when the listbox is already rendered
   * in the fixture (rare but useful for unit tests).
   */
  function addCombobox(combobox: Element, errorText: string): void {
    if (seen.has(combobox)) return;
    seen.add(combobox);
    const opener = comboboxOpenerSelector(combobox);
    if (!opener) return;
    const hidden = findHiddenInputNear(combobox);
    const primary = hidden ? selectorFor(hidden) : opener;
    const field: ValidationErrorField = {
      label: comboboxLabelOf(combobox) || 'Unnamed field',
      selector: primary || opener,
      errorMessage: (errorText || 'This field is required').replace(/\s+/g, ' ').trim(),
      type: 'combobox',
      comboboxOpener: opener,
    };
    // Scrape options from an already-rendered listbox on the same page.
    const listbox = findRenderedListbox(combobox);
    if (listbox) {
      const opts = Array.from(listbox.querySelectorAll('[role="option"]'))
        .map((o: any) => (o.textContent || '').replace(/\s+/g, ' ').trim())
        .filter(Boolean);
      if (opts.length > 0) field.options = opts;
    }
    results.push(field);
  }

  function radioLabelOf(radio: Element): string {
    const id = radio.getAttribute('id');
    if (id) {
      const ext = document.querySelector(`label[for="${id}"]`);
      if (ext && ext.textContent) {
        const t = ext.textContent.replace(/\s+/g, ' ').trim();
        if (t) return t;
      }
    }
    const parent = radio.parentElement;
    if (parent && parent.tagName.toLowerCase() === 'label') {
      const t = (parent.textContent || '').replace(/\s+/g, ' ').trim();
      if (t) return t;
    }
    const aria = radio.getAttribute('aria-label');
    if (aria) return aria.trim();
    const val = radio.getAttribute('value');
    return val && val.trim() ? val.trim() : 'Option';
  }

  function radioSelectorFor(radio: Element, name: string): string {
    const id = radio.getAttribute('id');
    if (id) return `#${cssEscape(id)}`;
    const val = radio.getAttribute('value') ?? '';
    const escName = name.replace(/"/g, '\\"');
    const escVal = val.replace(/"/g, '\\"');
    return `input[type="radio"][name="${escName}"][value="${escVal}"]`;
  }

  function findGroupLegend(radio: Element): string | null {
    let p: Element | null = radio.parentElement;
    for (let hops = 0; p && hops < 6; hops++, p = p.parentElement) {
      if (p.tagName.toLowerCase() === 'fieldset') {
        const legend = p.querySelector('legend');
        if (legend && legend.textContent) {
          const t = legend.textContent.replace(/\s+/g, ' ').trim();
          if (t) return t;
        }
      }
    }
    let q: Element | null = radio.parentElement;
    for (let hops = 0; q && hops < 4; hops++, q = q.parentElement) {
      const ref = q.getAttribute?.('aria-labelledby');
      if (ref) {
        const node = document.getElementById(ref);
        if (node && node.textContent) {
          const t = node.textContent.replace(/\s+/g, ' ').trim();
          if (t) return t;
        }
      }
    }
    return null;
  }

  function isCombobox(el: Element): boolean {
    const role = (el.getAttribute('role') || '').toLowerCase();
    if (role === 'combobox') return true;
    const hasPop = (el.getAttribute('aria-haspopup') || '').toLowerCase();
    if (hasPop === 'listbox') return true;
    return false;
  }

  function findComboboxForMarker(marker: Element): Element | null {
    if (isCombobox(marker)) return marker;
    const inside = marker.querySelector('[role="combobox"], [aria-haspopup="listbox"]');
    if (inside) return inside;
    let cursor: Element | null = marker.parentElement;
    for (let hops = 0; cursor && hops < 3; hops++, cursor = cursor.parentElement) {
      const nearby = cursor.querySelector('[role="combobox"], [aria-haspopup="listbox"]');
      if (nearby) return nearby;
    }
    return null;
  }

  function comboboxOpenerSelector(combobox: Element): string {
    const id = combobox.getAttribute('id');
    if (id) return `#${cssEscape(id)}`;
    let p: Element | null = combobox.parentElement;
    for (let hops = 0; p && hops < 3; hops++, p = p.parentElement) {
      const pid = p.getAttribute('id');
      if (pid) return `#${cssEscape(pid)}`;
    }
    const hidden = findHiddenInputNear(combobox);
    if (hidden) {
      const name = hidden.getAttribute('name');
      if (name) {
        const esc = name.replace(/"/g, '\\"');
        return `[name="${esc}"] ~ [role="combobox"], [role="combobox"]:has(+ [name="${esc}"])`;
      }
    }
    return '';
  }

  function findHiddenInputNear(combobox: Element): Element | null {
    let wrapper: Element | null = combobox.parentElement;
    for (let hops = 0; wrapper && hops < 4; hops++, wrapper = wrapper.parentElement) {
      const hidden = wrapper.querySelector('input[type="hidden"][name], input[aria-hidden="true"][name]');
      if (hidden) return hidden;
    }
    return null;
  }

  function comboboxLabelOf(combobox: Element): string {
    const labelledBy = combobox.getAttribute('aria-labelledby');
    if (labelledBy) {
      const parts = labelledBy.split(/\s+/).filter(Boolean);
      const texts: string[] = [];
      for (const part of parts) {
        const n = document.getElementById(part);
        if (n && n.textContent) texts.push(n.textContent.replace(/\s+/g, ' ').trim());
      }
      const joined = texts.join(' ').trim();
      if (joined) return joined;
    }
    const aria = combobox.getAttribute('aria-label');
    if (aria) return aria.trim();
    let p: Element | null = combobox.parentElement;
    for (let hops = 0; p && hops < 4; hops++, p = p.parentElement) {
      const lbl = p.querySelector('label');
      if (lbl && lbl.textContent) {
        const t = lbl.textContent.replace(/\s+/g, ' ').trim();
        if (t) return t;
      }
    }
    const hidden = findHiddenInputNear(combobox);
    if (hidden) {
      const n = hidden.getAttribute('name');
      if (n) return n;
    }
    return '';
  }

  /** Find a visible listbox rendered in the same wrapper as the combobox. */
  function findRenderedListbox(combobox: Element): Element | null {
    // Same document: if aria-controls points to a listbox, use it.
    const controls = combobox.getAttribute('aria-controls');
    if (controls) {
      const byId = document.getElementById(controls);
      if (byId) return byId;
    }
    // Walk up and check for a descendant [role="listbox"].
    let p: Element | null = combobox.parentElement;
    for (let hops = 0; p && hops < 4; hops++, p = p.parentElement) {
      const listbox = p.querySelector('[role="listbox"]');
      if (listbox) return listbox;
    }
    return null;
  }

  /**
   * Walk up to a few ancestor levels looking for a class-marked wrapper that
   * scopes this field. Inside that wrapper, return the first `.field__error`
   * (or similar) node's text. Stops at the first class-matched wrapper to
   * avoid leaking messages from sibling fields. Falls back to a sibling scan.
   */
  function findNearbyErrorMessage(input: Element): string | null {
    let p: Element | null = input.parentElement;
    for (let hops = 0; p && hops < 5; hops++, p = p.parentElement) {
      const pcls = p.getAttribute('class') || '';
      // Only consider ancestors whose own class hints "field wrapper".
      if (!classRegex.test(pcls) && !/field|select__container/i.test(pcls)) continue;
      const errNode = p.querySelector(
        '.field__error, .input--error, .error, [class*="error"], [class*="invalid"]'
      );
      if (errNode) {
        const txt = (errNode.textContent || '').replace(/\s+/g, ' ').trim();
        if (txt && txt.length < 200 && errNode !== input && !errNode.contains(input)) {
          return txt;
        }
      }
      // Found a wrapper, but no error node inside → don't keep climbing.
      break;
    }
    return findSiblingErrorMessage(input);
  }

  function findSiblingErrorMessage(input: Element): string | null {
    // Scan siblings + cousins for a short error string.
    const scan = (el: Element | null): string | null => {
      let n = 0;
      while (el && n < 5) {
        const cls = el.getAttribute?.('class') || '';
        const txt = (el.textContent || '').replace(/\s+/g, ' ').trim();
        if (txt && txt.length < 200 && (classRegex.test(cls) || textRegex.test(txt))) {
          return txt;
        }
        el = el.nextElementSibling as Element | null;
        n += 1;
      }
      return null;
    };
    const fromNext = scan(input.nextElementSibling as Element | null);
    if (fromNext) return fromNext;
    const parent = input.parentElement;
    if (parent) {
      const fromParentScan = scan(parent.firstElementChild as Element | null);
      if (fromParentScan && fromParentScan.toLowerCase() !== (input.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase()) {
        return fromParentScan;
      }
    }
    return null;
  }

  function findInputForMarker(marker: Element): Element | null {
    const tagSelf = marker.tagName.toLowerCase();
    if (tagSelf === 'input' || tagSelf === 'textarea' || tagSelf === 'select') return marker;
    // Try descendant first (error class lives on the wrapper div that
    // contains the input — e.g. Greenhouse's `.field.field--error` shell).
    const own = marker.querySelector('input, textarea, select');
    if (own) return own;
    // Walk up one or two levels at a time, but only search siblings of the
    // walker — NOT the whole ancestor subtree. That prevents picking up
    // some random input elsewhere on the form.
    let node: Element | null = marker;
    for (let hops = 0; node && hops < 3; hops++) {
      // Previous sibling first (error nodes commonly appear AFTER the input).
      let sib: Element | null = node.previousElementSibling;
      while (sib) {
        const tag = sib.tagName.toLowerCase();
        if (tag === 'input' || tag === 'textarea' || tag === 'select') return sib;
        const nested = sib.querySelector('input, textarea, select');
        if (nested) return nested;
        sib = sib.previousElementSibling;
      }
      // Next sibling (error nodes BEFORE the input are rare but happen).
      let after: Element | null = node.nextElementSibling;
      while (after) {
        const tag = after.tagName.toLowerCase();
        if (tag === 'input' || tag === 'textarea' || tag === 'select') return after;
        const nested = after.querySelector('input, textarea, select');
        if (nested) return nested;
        after = after.nextElementSibling;
      }
      node = node.parentElement;
    }
    return null;
  }

  // Pass 1: aria-invalid (inputs, selects, textareas, and comboboxes).
  const ariaInvalid = Array.from(document.querySelectorAll(
    'input[aria-invalid="true"], textarea[aria-invalid="true"], select[aria-invalid="true"], [role="combobox"][aria-invalid="true"], [aria-haspopup="listbox"][aria-invalid="true"]'
  )) as Element[];
  for (const input of ariaInvalid) {
    // Look for a wrapper error node so the message isn't always a generic
    // fallback — mirrors the live extractor's `findErrorNearby`.
    const nearby = findNearbyErrorMessage(input);
    const msg = nearby || 'This field is required';
    if ((input.getAttribute('type') || '').toLowerCase() === 'radio') {
      addRadioGroup(input, msg);
      continue;
    }
    if (isCombobox(input)) {
      addCombobox(input, msg);
      continue;
    }
    addField(input, msg);
  }

  // Pass 2: class-based markers.
  const all = Array.from(document.querySelectorAll('[class]')) as Element[];
  for (const node of all) {
    const cls = node.getAttribute('class') || '';
    if (!classRegex.test(cls)) continue;
    const tag = node.tagName.toLowerCase();
    if (tag === 'form' || tag === 'body' || tag === 'html') continue;
    // Combobox lookup first — react-select wraps a hidden <input>, and we
    // must avoid picking the hidden input (via findInputForMarker) when a
    // real combobox widget is available.
    const combobox = findComboboxForMarker(node);
    if (combobox) {
      const msg = node === combobox
        ? (findSiblingErrorMessage(node) || 'This field is required')
        : ((node.textContent || '').replace(/\s+/g, ' ').trim() || 'This field is required');
      addCombobox(combobox, msg);
      continue;
    }
    const input = findInputForMarker(node);
    if (!input) continue;
    // If the marker IS the input (e.g. `<select class="input--error">`),
    // its textContent is the option list — not a useful error message.
    // Look for a sibling/descendant error node instead, or fall back to
    // a generic "This field is required".
    const isInputMarker = input === node;
    let msg: string;
    if (isInputMarker) {
      msg = findSiblingErrorMessage(node) || 'This field is required';
    } else {
      msg = (node.textContent || '').replace(/\s+/g, ' ').trim() || 'This field is required';
    }
    if ((input.getAttribute('type') || '').toLowerCase() === 'radio') {
      addRadioGroup(input, msg);
      continue;
    }
    addField(input, msg);
  }

  // Pass 3: visible text nodes.
  const textCandidates = Array.from(document.querySelectorAll('span, div, p, small, em, strong, label')) as Element[];
  for (const node of textCandidates) {
    const hasElementChildren = Array.from(node.children).some((c: any) => {
      const tag = (c as Element).tagName.toLowerCase();
      return tag !== 'svg' && tag !== 'i';
    });
    if (hasElementChildren) continue;
    const txt = (node.textContent || '').replace(/\s+/g, ' ').trim();
    if (!txt || txt.length > 120) continue;
    if (!textRegex.test(txt)) continue;
    const input = findInputForMarker(node);
    if (input) addField(input, txt);
  }

  return results;
}
