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
   */
  type: 'text' | 'email' | 'tel' | 'url' | 'textarea' | 'select' | 'file' | 'checkbox' | 'radio' | 'other';
  /** Only present for selects — the option texts the user can choose from. */
  options?: string[];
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

      // ---------------------------------------------------------------
      // Pass 1: explicit `[aria-invalid="true"]` inputs.
      // ---------------------------------------------------------------
      const ariaInvalid = Array.from(document.querySelectorAll(
        'input[aria-invalid="true"], textarea[aria-invalid="true"], select[aria-invalid="true"]'
      )) as HTMLElement[];
      for (const input of ariaInvalid) {
        // Try to read a nearby error node for the message.
        const msg = findErrorNearby(input) || 'This field is required';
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
        const input = findInputForErrorMarker(node);
        if (!input) continue;
        const isInputMarker = input === node;
        let msg: string;
        if (isInputMarker) {
          msg = findSiblingErrorText(node) || 'This field is required';
        } else {
          msg = (node.textContent || '').replace(/\s+/g, ' ').trim() || 'This field is required';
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
    },
    { classRe, textRe },
  );

  return raws as ValidationErrorField[];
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

  // Pass 1: aria-invalid.
  const ariaInvalid = Array.from(document.querySelectorAll(
    'input[aria-invalid="true"], textarea[aria-invalid="true"], select[aria-invalid="true"]'
  )) as Element[];
  for (const input of ariaInvalid) addField(input, 'This field is required');

  // Pass 2: class-based markers.
  const all = Array.from(document.querySelectorAll('[class]')) as Element[];
  for (const node of all) {
    const cls = node.getAttribute('class') || '';
    if (!classRegex.test(cls)) continue;
    const tag = node.tagName.toLowerCase();
    if (tag === 'form' || tag === 'body' || tag === 'html') continue;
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
