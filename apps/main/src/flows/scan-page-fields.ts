import type { Page } from 'playwright';
import { parseHTML } from 'linkedom';

/**
 * Unified field-extraction layer used by BOTH the initial fill-form pass and
 * the validation-error recovery loop.
 *
 * The initial pass used to call `parseFormFieldsFromHtml(html)` which only
 * detected native `<input>`, `<select>`, and `<textarea>` elements. That
 * missed react-select comboboxes (every Greenhouse "Yes/No" question),
 * radio groups, and intl-tel-input compound widgets. Those same widgets
 * were already handled by the validation-recovery scanner, so this module
 * consolidates both paths onto the same detection rules.
 *
 * Exports two entry points:
 *   - `scanPageFields(page, { errorsOnly? })` — live-page variant, requires
 *     a Playwright `Page`. Can open combobox menus to snapshot options.
 *   - `scanPageFieldsFromHtml(html, { errorsOnly? })` — pure-HTML variant
 *     for unit tests. No click-to-open, so combobox options are only
 *     populated when the listbox is pre-rendered in the fixture.
 */

/**
 * A single fillable form field. The shape is shared between the pre-submit
 * fill pass (returns every fillable field on the page) and the post-submit
 * recovery pass (returns only fields with visible error markers).
 */
export interface PageField {
  /** name attribute, id, or synthesized identifier. Never empty. */
  name: string;
  /** Human-readable label pulled from the DOM. */
  label: string;
  /**
   * Coarse widget type. `combobox` covers react-select / Headless UI /
   * any custom `role="combobox"` div. `phone_intl` covers intl-tel-input
   * (a compound tel input + country-picker combobox).
   */
  type:
    | 'text'
    | 'email'
    | 'tel'
    | 'url'
    | 'textarea'
    | 'select'
    | 'combobox'
    | 'file'
    | 'checkbox'
    | 'radio'
    | 'phone_intl'
    | 'other';
  placeholder?: string;
  /** Options presented to the user. Present for select / combobox / radio. */
  options?: string[];
  /**
   * Per-option selectors (indices align 1:1 with `options`). Present for
   * radios (individual `<input type=radio>` selectors) and combobox (when
   * we managed to snapshot the open listbox; otherwise absent and the
   * write-side falls back to searching `[role="option"]` by visible text).
   */
  optionSelectors?: string[];
  /** For combobox only: click target that opens the listbox menu. */
  comboboxOpener?: string;
  /** Primary CSS selector for fills. Same as `comboboxOpener` for comboboxes. */
  selector: string;
  required?: boolean;
  /** Populated only when scanned with `errorsOnly: true`. */
  errorMessage?: string;
  /** For phone_intl: selector for the country-picker button. */
  countrySelector?: string;
  /** For phone_intl: selector for the `<input type="tel">`. */
  phoneInputSelector?: string;
}

export interface ScanOptions {
  /**
   * When true, filter to only fields with error markers (matching the old
   * `extractValidationErrors` behavior). When false/absent, return every
   * fillable field on the page.
   */
  errorsOnly?: boolean;
}

/**
 * Class regex used to flag an element as "error-ish". Matches the common
 * ATS patterns: Greenhouse (`.field__error`, `.input--error`,
 * `.select__container--is-invalid`), Lever (`.error`, `.invalid`),
 * Workday (`.required-field`), and generic `[class*="error"]`.
 */
const ERROR_CLASS_RE = /error|invalid|required-field|field__error|input--error/i;

/**
 * Visible text near an input that indicates a validation error. Matched
 * case-insensitively against a node's trimmed textContent.
 */
const ERROR_TEXT_RE = /^(this field is required|please (select|fix|enter|choose|provide|answer|complete)|required|must .*(fill|enter|select|provide))/i;

/**
 * Classes / role markers used to detect intl-tel-input widgets. intl-tel-input
 * wraps a `<input type="tel">` with a country-picker sibling. We detect either
 * the picker's classes OR an adjacent `[role="combobox"]` that points at a
 * tel input.
 */
const INTL_TEL_MARKER_RE = /iti__flag|iti__selected-flag|iti__country-container|iti-\d|iti__flag-container/i;

// -------------------------------------------------------------------------
// Live-page scanner (Playwright). `page.evaluate`s a DOM walk, then enriches
// comboboxes by clicking to open the listbox for option snapshots.
// -------------------------------------------------------------------------

interface RawField {
  name: string;
  label: string;
  type: PageField['type'];
  placeholder?: string;
  options?: string[];
  optionSelectors?: string[];
  comboboxOpener?: string;
  selector: string;
  required?: boolean;
  errorMessage?: string;
  countrySelector?: string;
  phoneInputSelector?: string;
}

/**
 * Walk the live DOM and return every fillable field (or only error-flagged
 * ones if `errorsOnly`).
 *
 * The scanner runs in three phases:
 *   1. Detect compound widgets FIRST (combobox, radio group, phone_intl).
 *      These own one or more native `<input>`s that should NOT be emitted
 *      as standalone fields (e.g. react-select's search-input child, the
 *      hidden input that posts, intl-tel-input's tel + picker pair).
 *   2. Mark the consumed native inputs as "owned" by their compound parent.
 *   3. Walk native `<input>`/`<select>`/`<textarea>` and emit any that
 *      aren't already owned.
 *
 * Then, out-of-evaluate, enrich comboboxes by clicking them open and
 * snapshotting `[role="option"]` text.
 */
export async function scanPageFields(page: Page, opts: ScanOptions = {}): Promise<PageField[]> {
  const classRe = ERROR_CLASS_RE.source;
  const textRe = ERROR_TEXT_RE.source;
  const intlRe = INTL_TEL_MARKER_RE.source;
  const errorsOnly = !!opts.errorsOnly;

  const raws = await page.evaluate(
    ({ classRe, textRe, intlRe, errorsOnly }) => {
      const classRegex = new RegExp(classRe, 'i');
      const textRegex = new RegExp(textRe, 'i');
      const intlRegex = new RegExp(intlRe, 'i');

      const results: RawField[] = [];
      const ownedInputs = new Set<Element>();
      const consumedRadioNames = new Set<string>();
      const consumedComboboxes = new Set<Element>();
      const seenErrorFields = new Set<string>();

      // ---------------- Visibility --------------------------------------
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

      // ---------------- Label + selector helpers ------------------------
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
          const parts = labelledBy.split(/\s+/).filter(Boolean);
          const texts: string[] = [];
          for (const p of parts) {
            const n = document.getElementById(p);
            if (n && n.textContent) texts.push(n.textContent.replace(/\s+/g, ' ').trim());
          }
          const joined = texts.join(' ').trim();
          if (joined) return joined;
        }
        return input.getAttribute('name') || input.getAttribute('id') || '';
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

      function typeOfNative(input: HTMLElement): PageField['type'] {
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

      function optionsOfSelect(input: HTMLElement): string[] | undefined {
        if (input.tagName.toLowerCase() !== 'select') return undefined;
        const opts = Array.from(input.querySelectorAll('option'))
          .map(o => (o.textContent || '').trim())
          .filter(Boolean);
        return opts.length > 0 ? opts : undefined;
      }

      function isCombobox(el: HTMLElement): boolean {
        const role = (el.getAttribute('role') || '').toLowerCase();
        if (role === 'combobox') return true;
        const hasPop = (el.getAttribute('aria-haspopup') || '').toLowerCase();
        if (hasPop === 'listbox' || hasPop === 'true') return true;
        return false;
      }

      /** Find a hidden `<input>` inside the combobox's wrapper (what actually posts). */
      function findHiddenInputNear(combobox: HTMLElement): HTMLElement | null {
        let wrapper: Element | null = combobox.parentElement;
        for (let hops = 0; wrapper && hops < 4; hops++, wrapper = wrapper.parentElement) {
          const hidden = wrapper.querySelector(
            'input[type="hidden"][name], input[aria-hidden="true"][name]'
          ) as HTMLElement | null;
          if (hidden) return hidden;
        }
        return null;
      }

      /**
       * React-select renders a visible `<input type="text">` inside the
       * combobox that serves as the search box — it's NOT the form value.
       * Mark any input inside the combobox or its parent `.select__container`
       * as owned so it doesn't appear as a separate field.
       */
      function markComboboxOwnedInputs(combobox: HTMLElement): void {
        // Any input strictly inside the combobox.
        const inside = Array.from(combobox.querySelectorAll('input, textarea')) as Element[];
        for (const i of inside) ownedInputs.add(i);

        // Climb to a likely wrapper (`.select__container`, `.field`) and own
        // its inputs too — react-select puts the hidden input as a sibling.
        let wrapper: Element | null = combobox.parentElement;
        for (let hops = 0; wrapper && hops < 4; hops++, wrapper = wrapper.parentElement) {
          const cls = (wrapper as HTMLElement).getAttribute?.('class') || '';
          const isSelectWrapper = /select__container|select__control|select-container/i.test(cls)
            || /field$|field\s|field\b/.test(cls)
            || wrapper.querySelector('[role="combobox"]') !== null;
          if (isSelectWrapper) {
            const inps = Array.from(wrapper.querySelectorAll('input, textarea')) as Element[];
            for (const i of inps) {
              // Don't own the combobox itself if it somehow tagged as input.
              if (i === combobox) continue;
              // Only own text / hidden inputs — keep any radios/file inputs free.
              const t = (i.getAttribute('type') || (i as HTMLElement).tagName.toLowerCase()).toLowerCase();
              if (
                t === 'hidden' ||
                t === 'text' ||
                t === 'textarea' ||
                t === 'search'
              ) {
                ownedInputs.add(i);
              }
            }
            break;
          }
        }
      }

      function comboboxOpenerSelector(combobox: HTMLElement): string {
        const id = combobox.getAttribute('id');
        if (id) return `#${CSS.escape(id)}`;
        let p: Element | null = combobox.parentElement;
        for (let hops = 0; p && hops < 3; hops++, p = p.parentElement) {
          const pid = p.getAttribute('id');
          if (pid) return `#${CSS.escape(pid)}`;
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

      function comboboxLabelOf(combobox: HTMLElement): string {
        const labelledBy = combobox.getAttribute('aria-labelledby');
        if (labelledBy) {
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

      /** Search within/near an error marker for a combobox widget. */
      function findComboboxForMarker(marker: Element): HTMLElement | null {
        if (marker instanceof HTMLElement && isCombobox(marker)) return marker;
        const inside = marker.querySelector('[role="combobox"], [aria-haspopup="listbox"], [aria-haspopup="true"]') as HTMLElement | null;
        if (inside) return inside;
        let cursor: Element | null = marker.parentElement;
        for (let hops = 0; cursor && hops < 3; hops++, cursor = cursor.parentElement) {
          const nearby = cursor.querySelector('[role="combobox"], [aria-haspopup="listbox"], [aria-haspopup="true"]') as HTMLElement | null;
          if (nearby) return nearby;
        }
        return null;
      }

      function findRenderedListbox(combobox: HTMLElement): Element | null {
        const controls = combobox.getAttribute('aria-controls');
        if (controls) {
          const byId = document.getElementById(controls);
          if (byId) return byId;
        }
        let p: Element | null = combobox.parentElement;
        for (let hops = 0; p && hops < 4; hops++, p = p.parentElement) {
          const listbox = p.querySelector('[role="listbox"]');
          if (listbox) return listbox;
        }
        return null;
      }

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
          const t = (parent.textContent || '').replace(/\s+/g, ' ').trim();
          if (t) return t;
        }
        const aria = radio.getAttribute('aria-label');
        if (aria) return aria.trim();
        const val = radio.getAttribute('value');
        return val && val.trim() ? val.trim() : 'Option';
      }

      function radioSelectorFor(radio: HTMLElement, name: string): string {
        const id = radio.getAttribute('id');
        if (id) return `#${CSS.escape(id)}`;
        const val = radio.getAttribute('value') ?? '';
        const escName = name.replace(/"/g, '\\"');
        const escVal = val.replace(/"/g, '\\"');
        return `input[type="radio"][name="${escName}"][value="${escVal}"]`;
      }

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

      // ---------------- Error-nearby helpers ----------------------------
      function findErrorNearby(input: HTMLElement): string | null {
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

      function findInputForErrorMarker(marker: Element): HTMLElement | null {
        const tagSelf = marker.tagName.toLowerCase();
        if (tagSelf === 'input' || tagSelf === 'textarea' || tagSelf === 'select') {
          return marker as HTMLElement;
        }
        const own = marker.querySelector('input, textarea, select') as HTMLElement | null;
        if (own) return own;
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

      // ---------------- intl-tel-input detection ------------------------
      /**
       * Find intl-tel-input compound widgets on the page. We look for
       * `<input type="tel">` that sit next to an iti__-classed element
       * OR an adjacent `[role="combobox"]` that names itself the country
       * picker. Returns the tel input + the country picker selector for
       * each detected widget.
       */
      function detectIntlTelWidgets(): Array<{ telInput: HTMLElement; countryOpener: HTMLElement | null; wrapper: Element | null }> {
        const out: Array<{ telInput: HTMLElement; countryOpener: HTMLElement | null; wrapper: Element | null }> = [];
        const telInputs = Array.from(document.querySelectorAll('input[type="tel"]')) as HTMLElement[];
        for (const tel of telInputs) {
          // Walk up looking for the iti wrapper or a nearby country picker.
          let wrapper: Element | null = tel.parentElement;
          let countryOpener: HTMLElement | null = null;
          let foundIti = false;
          for (let hops = 0; wrapper && hops < 4; hops++, wrapper = wrapper.parentElement) {
            const cls = wrapper.getAttribute?.('class') || '';
            if (intlRegex.test(cls)) {
              foundIti = true;
              // Prefer .iti__selected-flag or any role="combobox" inside.
              countryOpener =
                (wrapper.querySelector('.iti__selected-flag') as HTMLElement | null) ||
                (wrapper.querySelector('[role="combobox"]') as HTMLElement | null) ||
                null;
              break;
            }
            // Also check siblings inside this wrapper for iti classes.
            const flagEl = wrapper.querySelector('[class*="iti__flag"], [class*="iti__selected-flag"], [class*="iti__country-container"]');
            if (flagEl) {
              foundIti = true;
              countryOpener =
                (wrapper.querySelector('.iti__selected-flag') as HTMLElement | null) ||
                (wrapper.querySelector('[role="combobox"]') as HTMLElement | null) ||
                null;
              break;
            }
          }
          if (foundIti) {
            out.push({ telInput: tel, countryOpener, wrapper });
          }
        }
        return out;
      }

      function errorMessageForField(field: Element): string {
        if (field instanceof HTMLElement) {
          const msg = findErrorNearby(field);
          if (msg) return msg;
        }
        return 'This field is required';
      }

      /**
       * Is this element (or its immediate wrapper) error-flagged?
       *
       * We check, in order:
       *   1. `aria-invalid="true"` on the element.
       *   2. An error-matching class on the element itself.
       *   3. An error-matching class on a wrapping ancestor — but only if
       *      that wrapper is a "field-sized" container (label, fieldset,
       *      `.field`, `.form-group`, `.select__container`, etc). This
       *      prevents a form-level `.error` from bleeding into every field.
       *   4. An error node (e.g. `.field__error`) inside the SAME wrapper.
       *   5. A short text node inside the wrapper (or immediate next sibling)
       *      whose text matches the "please select / required" pattern.
       */
      function hasErrorMarker(el: Element): boolean {
        if ((el as HTMLElement).getAttribute?.('aria-invalid') === 'true') return true;
        const cls = (el as HTMLElement).getAttribute?.('class') || '';
        if (classRegex.test(cls)) return true;
        let p: Element | null = el.parentElement;
        for (let hops = 0; p && hops < 5; hops++, p = p.parentElement) {
          const pcls = p.getAttribute?.('class') || '';
          const tag = p.tagName.toLowerCase();
          const isWrapper = tag === 'label' || tag === 'fieldset' ||
            /\b(field|form-group|form-item|input-wrapper|select__container|select-container|form-field)\b/.test(pcls);
          if (!isWrapper) continue;
          if (classRegex.test(pcls)) return true;
          const errNode = p.querySelector(
            '.field__error, .input--error, .error, [class*="error"], [class*="invalid"]'
          );
          if (errNode && errNode !== el && !errNode.contains(el)) return true;
          if (hasErrorTextInside(p, el)) return true;
          return false;
        }
        let sib: Element | null = el.nextElementSibling;
        for (let i = 0; sib && i < 2; i++, sib = sib.nextElementSibling) {
          const txt = (sib.textContent || '').replace(/\s+/g, ' ').trim();
          if (txt && txt.length < 120 && textRegex.test(txt)) return true;
        }
        return false;
      }

      /** Leaf-text scan inside a wrapper for "please select / required" patterns. */
      function hasErrorTextInside(wrapper: Element, input: Element): boolean {
        const candidates = Array.from(wrapper.querySelectorAll('span, div, p, small, em, strong, label')) as Element[];
        for (const c of candidates) {
          if (c === input || c.contains(input)) continue;
          const hasChildren = Array.from(c.children).some((ch: any) => {
            const t = (ch as Element).tagName.toLowerCase();
            return t !== 'svg' && t !== 'i';
          });
          if (hasChildren) continue;
          const txt = (c.textContent || '').replace(/\s+/g, ' ').trim();
          if (txt && txt.length < 120 && textRegex.test(txt)) return true;
        }
        return false;
      }

      // ---------------- Phase 1: intl-tel-input compound fields ---------
      const intlWidgets = detectIntlTelWidgets();
      for (const w of intlWidgets) {
        const telSel = selectorFor(w.telInput);
        if (!telSel) continue;
        ownedInputs.add(w.telInput);
        // Country picker's hidden helper input is also owned.
        if (w.wrapper) {
          const helpers = Array.from(w.wrapper.querySelectorAll('input[type="hidden"]')) as Element[];
          for (const h of helpers) ownedInputs.add(h);
        }
        const countrySel = w.countryOpener ? selectorFor(w.countryOpener) || '.iti__selected-flag' : '';
        const rawName = w.telInput.getAttribute('name') || w.telInput.getAttribute('id') || 'phone';
        const hasErr = errorsOnly ? hasErrorMarker(w.telInput) || (w.wrapper ? hasErrorMarker(w.wrapper) : false) : true;
        if (errorsOnly && !hasErr) continue;
        const field: RawField = {
          name: rawName,
          label: labelOf(w.telInput) || 'Phone',
          type: 'phone_intl',
          selector: telSel,
          phoneInputSelector: telSel,
          countrySelector: countrySel || undefined,
          required: w.telInput.hasAttribute('required'),
        };
        const placeholder = w.telInput.getAttribute('placeholder');
        if (placeholder) field.placeholder = placeholder;
        if (errorsOnly) field.errorMessage = errorMessageForField(w.telInput);
        results.push(field);
      }

      // ---------------- Phase 2: comboboxes -----------------------------
      const comboboxes = Array.from(
        document.querySelectorAll('[role="combobox"], [aria-haspopup="listbox"], [aria-haspopup="true"]')
      ) as HTMLElement[];
      for (const cb of comboboxes) {
        if (consumedComboboxes.has(cb)) continue;
        // Skip intl-tel-input country pickers — those were already consumed.
        let isIntlPicker = false;
        for (const w of intlWidgets) {
          if (w.countryOpener === cb || (w.wrapper && w.wrapper.contains(cb))) {
            isIntlPicker = true;
            break;
          }
        }
        if (isIntlPicker) {
          consumedComboboxes.add(cb);
          continue;
        }
        if (!isVisible(cb)) continue;
        consumedComboboxes.add(cb);
        markComboboxOwnedInputs(cb);

        const opener = comboboxOpenerSelector(cb);
        if (!opener) continue;
        const hidden = findHiddenInputNear(cb);
        const primary = hidden ? selectorFor(hidden) : opener;

        const hasErr = errorsOnly ? hasErrorMarker(cb) || (hidden ? hasErrorMarker(hidden) : false) : true;
        if (errorsOnly && !hasErr) continue;

        const field: RawField = {
          name: (hidden?.getAttribute('name') || cb.getAttribute('id') || cb.getAttribute('name') || 'combobox'),
          label: comboboxLabelOf(cb) || 'Unnamed field',
          type: 'combobox',
          selector: primary || opener,
          comboboxOpener: opener,
          required: cb.hasAttribute('aria-required') || (hidden ? hidden.hasAttribute('required') : false),
        };
        if (errorsOnly) field.errorMessage = errorMessageForField(cb);

        // If a listbox is already in the DOM, snapshot options now. Otherwise
        // the out-of-evaluate enrichment step will open the menu later.
        const rendered = findRenderedListbox(cb);
        if (rendered) {
          const opts = Array.from(rendered.querySelectorAll('[role="option"]'))
            .map(o => (o.textContent || '').replace(/\s+/g, ' ').trim())
            .filter(Boolean);
          if (opts.length > 0) field.options = opts;
        }
        results.push(field);
      }

      // ---------------- Phase 3: radio groups ---------------------------
      const radios = Array.from(document.querySelectorAll('input[type="radio"][name]')) as HTMLElement[];
      for (const r of radios) {
        if (ownedInputs.has(r)) continue;
        const name = r.getAttribute('name');
        if (!name) continue;
        if (consumedRadioNames.has(name)) continue;
        consumedRadioNames.add(name);
        const escName = name.replace(/"/g, '\\"');
        const members = Array.from(
          document.querySelectorAll(`input[type="radio"][name="${escName}"]`)
        ) as HTMLElement[];
        if (members.length === 0) continue;
        for (const m of members) ownedInputs.add(m);

        const hasErr = errorsOnly ? members.some(m => hasErrorMarker(m)) : true;
        if (errorsOnly && !hasErr) continue;

        const options: string[] = [];
        const optionSelectors: string[] = [];
        for (const m of members) {
          options.push(radioLabelOf(m));
          optionSelectors.push(radioSelectorFor(m, name));
        }
        const legend = findGroupLegend(r);
        const field: RawField = {
          name,
          label: legend || labelOf(r) || name,
          type: 'radio',
          selector: `[name="${escName}"]`,
          options,
          optionSelectors,
          required: members.some(m => m.hasAttribute('required')),
        };
        if (errorsOnly) {
          const withErr = members.find(m => hasErrorMarker(m)) || r;
          field.errorMessage = errorMessageForField(withErr);
        }
        results.push(field);
      }

      // ---------------- Phase 4: native inputs / selects / textareas ---
      const natives = Array.from(document.querySelectorAll('input, textarea, select')) as HTMLElement[];
      for (const el of natives) {
        if (ownedInputs.has(el)) continue;
        const t = (el.getAttribute('type') || '').toLowerCase();
        if (t === 'hidden') continue;
        const tag = el.tagName.toLowerCase();
        if (tag === 'input' && t === 'radio') continue; // already handled
        if (!isVisible(el)) {
          // Visibility for selects / file inputs in errorsOnly mode: only
          // emit if something flags them explicitly.
          if (!errorsOnly) continue;
        }
        const rawName = el.getAttribute('name') || el.getAttribute('id') || '';
        if (!rawName) continue;

        const sel = selectorFor(el);
        if (!sel) continue;

        const hasErr = errorsOnly ? hasErrorMarker(el) : true;
        if (errorsOnly && !hasErr) continue;

        const key = sel;
        if (seenErrorFields.has(key) && errorsOnly) continue;
        seenErrorFields.add(key);

        const field: RawField = {
          name: rawName,
          label: labelOf(el) || rawName,
          type: typeOfNative(el),
          selector: sel,
          required: el.hasAttribute('required'),
        };
        const placeholder = el.getAttribute('placeholder');
        if (placeholder) field.placeholder = placeholder;
        const opts = optionsOfSelect(el);
        if (opts) field.options = opts;
        if (errorsOnly) field.errorMessage = errorMessageForField(el);
        results.push(field);
      }

      return results;
    },
    { classRe, textRe, intlRe, errorsOnly },
  );

  // ----------------------------------------------------------------------
  // Enrichment pass: for each combobox without snapshotted options, click
  // its opener, wait for the listbox, scrape `[role="option"]` text, then
  // Escape. Per-field try/catch so one broken widget doesn't kill the rest.
  // ----------------------------------------------------------------------
  for (const raw of raws) {
    if (raw.type !== 'combobox') continue;
    if (raw.options && raw.options.length > 0) continue;
    if (!raw.comboboxOpener) continue;
    try {
      const opts = await snapshotComboboxOptions(page, raw.comboboxOpener);
      if (opts && opts.length > 0) {
        raw.options = opts;
      }
    } catch (err) {
      console.error('[scan-page-fields] combobox snapshot failed', raw.comboboxOpener, err);
    }
  }

  return raws as PageField[];
}

/**
 * Click the combobox opener, wait for the listbox to render, snapshot each
 * `[role="option"]`'s text, then close the menu. Idempotent — if the menu
 * was already open we still try Escape before returning.
 */
async function snapshotComboboxOptions(page: Page, openerSelector: string): Promise<string[] | null> {
  const opener = page.locator(openerSelector).first();
  if ((await opener.count().catch(() => 0)) === 0) return null;
  const alreadyOpen = (await opener.getAttribute('aria-expanded').catch(() => null)) === 'true';
  if (!alreadyOpen) {
    try {
      await opener.click({ timeout: 1000 });
    } catch {
      return null;
    }
  }
  let opts: string[] = [];
  try {
    await page.waitForSelector('[role="option"]', { state: 'visible', timeout: 800 });
    // Filter to VISIBLE options only. Greenhouse pages include the
    // intl-tel-input country list (244 countries, all tagged [role="option"])
    // in the DOM at all times, display:none until clicked. Without this
    // filter, every combobox we snapshot would return 244 country names PLUS
    // its own 2 options, and Claude would pick a country for "Are you 18?".
    opts = await page.$$eval('[role="option"]', nodes =>
      nodes
        .filter(n => {
          const rect = (n as HTMLElement).getBoundingClientRect();
          if (rect.width <= 0 || rect.height <= 0) return false;
          // Check computed style too — belt-and-suspenders against
          // visibility:hidden / opacity:0 with reserved layout space.
          const style = window.getComputedStyle(n as HTMLElement);
          if (style.display === 'none') return false;
          if (style.visibility === 'hidden') return false;
          return true;
        })
        .map(n => (n.textContent || '').replace(/\s+/g, ' ').trim())
        .filter(Boolean),
    );
  } catch {
    opts = [];
  } finally {
    try { await page.keyboard.press('Escape'); } catch { /* ignore */ }
    const stillOpen = await opener.getAttribute('aria-expanded').catch(() => null);
    if (stillOpen === 'true') {
      try { await page.keyboard.press('Escape'); } catch { /* ignore */ }
    }
  }
  return opts;
}

// -------------------------------------------------------------------------
// Pure-HTML variant (linkedom). Used by unit tests — no click-to-open, so
// combobox options are only populated if the listbox is pre-rendered in
// the fixture.
// -------------------------------------------------------------------------

/**
 * HTML-string scanner. Default `errorsOnly: true` keeps backwards compat
 * with the old `extractValidationErrorsFromHtml` callers.
 */
export function scanPageFieldsFromHtml(html: string, opts: ScanOptions = { errorsOnly: true }): PageField[] {
  const { document } = parseHTML(html);
  const classRegex = ERROR_CLASS_RE;
  const textRegex = ERROR_TEXT_RE;
  const intlRegex = INTL_TEL_MARKER_RE;
  const errorsOnly = !!opts.errorsOnly;

  const results: PageField[] = [];
  const ownedInputs = new Set<Element>();
  const consumedRadioNames = new Set<string>();
  const consumedComboboxes = new Set<Element>();

  // ------ helpers (mirror of the in-evaluate versions, simpler DOM) -----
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
    const labelledBy = input.getAttribute('aria-labelledby');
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
    return input.getAttribute('name') || input.getAttribute('id') || '';
  }

  function selectorFor(input: Element): string {
    const id = input.getAttribute('id');
    if (id) return `#${cssEscape(id)}`;
    const name = input.getAttribute('name');
    if (name) return `[name="${name.replace(/"/g, '\\"')}"]`;
    return '';
  }

  function typeOfNative(input: Element): PageField['type'] {
    const tag = input.tagName.toLowerCase();
    if (tag === 'textarea') return 'textarea';
    if (tag === 'select') return 'select';
    const t = (input.getAttribute('type') || '').toLowerCase();
    if (t === 'text' || t === 'email' || t === 'tel' || t === 'url') return t as PageField['type'];
    if (t === 'file') return 'file';
    if (t === 'checkbox') return 'checkbox';
    if (t === 'radio') return 'radio';
    return 'other';
  }

  function optionsOfSelect(input: Element): string[] | undefined {
    if (input.tagName.toLowerCase() !== 'select') return undefined;
    const opts = Array.from(input.querySelectorAll('option'))
      .map((o: any) => (o.textContent || '').trim())
      .filter(Boolean);
    return opts.length > 0 ? opts : undefined;
  }

  function isCombobox(el: Element): boolean {
    const role = (el.getAttribute('role') || '').toLowerCase();
    if (role === 'combobox') return true;
    const hasPop = (el.getAttribute('aria-haspopup') || '').toLowerCase();
    if (hasPop === 'listbox' || hasPop === 'true') return true;
    return false;
  }

  function findHiddenInputNear(combobox: Element): Element | null {
    let wrapper: Element | null = combobox.parentElement;
    for (let hops = 0; wrapper && hops < 4; hops++, wrapper = wrapper.parentElement) {
      const hidden = wrapper.querySelector('input[type="hidden"][name], input[aria-hidden="true"][name]');
      if (hidden) return hidden;
    }
    return null;
  }

  function markComboboxOwnedInputs(combobox: Element): void {
    const inside = Array.from(combobox.querySelectorAll('input, textarea')) as Element[];
    for (const i of inside) ownedInputs.add(i);
    let wrapper: Element | null = combobox.parentElement;
    for (let hops = 0; wrapper && hops < 4; hops++, wrapper = wrapper.parentElement) {
      const cls = wrapper.getAttribute?.('class') || '';
      const isSelectWrapper = /select__container|select__control|select-container/i.test(cls)
        || /field$|field\s|field\b/.test(cls)
        || wrapper.querySelector('[role="combobox"]') !== null;
      if (isSelectWrapper) {
        const inps = Array.from(wrapper.querySelectorAll('input, textarea')) as Element[];
        for (const i of inps) {
          if (i === combobox) continue;
          const t = (i.getAttribute('type') || i.tagName.toLowerCase()).toLowerCase();
          if (t === 'hidden' || t === 'text' || t === 'textarea' || t === 'search') {
            ownedInputs.add(i);
          }
        }
        break;
      }
    }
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

  function findRenderedListbox(combobox: Element): Element | null {
    const controls = combobox.getAttribute('aria-controls');
    if (controls) {
      const byId = document.getElementById(controls);
      if (byId) return byId;
    }
    let p: Element | null = combobox.parentElement;
    for (let hops = 0; p && hops < 4; hops++, p = p.parentElement) {
      const listbox = p.querySelector('[role="listbox"]');
      if (listbox) return listbox;
    }
    return null;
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

  function findSiblingErrorMessage(input: Element): string | null {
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

  function findNearbyErrorMessage(input: Element): string | null {
    let p: Element | null = input.parentElement;
    for (let hops = 0; p && hops < 5; hops++, p = p.parentElement) {
      const pcls = p.getAttribute('class') || '';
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
      break;
    }
    return findSiblingErrorMessage(input);
  }

  function errorMessageForField(field: Element): string {
    return findNearbyErrorMessage(field) || 'This field is required';
  }

  /**
   * Is this element (or its immediate wrapper) error-flagged?
   *
   * We check, in order:
   *   1. `aria-invalid="true"` on the element.
   *   2. An error-matching class on the element itself.
   *   3. An error-matching class on a wrapping ancestor — but only if that
   *      wrapper is a "field-sized" container (has `field`, `form-group`,
   *      `select__container`, or a similar wrapper class), not an arbitrary
   *      ancestor. This prevents a form-level `.error` sibling from bleeding
   *      into every field in the form.
   *   4. An error node (e.g. `.field__error`) inside the SAME immediate
   *      wrapper (identified by matching a wrapper class).
   *   5. A sibling node whose visible text matches the "please select /
   *      required" pattern. This catches plain markup (no classes) — scoped
   *      to IMMEDIATE siblings of the input so the scan can't leak across
   *      unrelated form fields.
   */
  function hasErrorMarker(el: Element): boolean {
    if (el.getAttribute('aria-invalid') === 'true') return true;
    const cls = el.getAttribute('class') || '';
    if (classRegex.test(cls)) return true;
    // Walk up a few levels, stopping at the first class-qualified wrapper
    // (label, field, form-group, select__container). Only that wrapper's
    // classes + its descendants' classes count as error markers for THIS
    // field.
    let p: Element | null = el.parentElement;
    for (let hops = 0; p && hops < 5; hops++, p = p.parentElement) {
      const pcls = p.getAttribute('class') || '';
      const tag = p.tagName.toLowerCase();
      const isWrapper = tag === 'label' || tag === 'fieldset' ||
        /\b(field|form-group|form-item|input-wrapper|select__container|select-container|form-field)\b/.test(pcls);
      if (!isWrapper) continue;
      // This is the nearest field-level wrapper. Check it:
      if (classRegex.test(pcls)) return true;
      // Look for an error-class node inside the wrapper but outside the input
      // itself (e.g. `.field__error` sibling of the input).
      const errNode = p.querySelector(
        '.field__error, .input--error, .error, [class*="error"], [class*="invalid"]'
      );
      if (errNode && errNode !== el && !errNode.contains(el)) return true;
      // Also check text content of wrapper's leaf children for an error pattern.
      if (hasErrorTextInside(p, el)) return true;
      // Stop at the first wrapper — don't keep climbing past it.
      return false;
    }
    // No field wrapper found — scan immediate next siblings for a short text
    // node that matches the error regex. Only checks 2 siblings to keep the
    // scope tight.
    let sib: Element | null = el.nextElementSibling;
    for (let i = 0; sib && i < 2; i++, sib = sib.nextElementSibling) {
      const txt = (sib.textContent || '').replace(/\s+/g, ' ').trim();
      if (txt && txt.length < 120 && textRegex.test(txt)) return true;
    }
    return false;
  }

  /**
   * Walk leaf-ish descendants of a wrapper, looking for a short text string
   * matching the error regex. Skips the input itself and any node that
   * contains it (to avoid matching the input's own textContent).
   */
  function hasErrorTextInside(wrapper: Element, input: Element): boolean {
    const candidates = Array.from(wrapper.querySelectorAll('span, div, p, small, em, strong, label')) as Element[];
    for (const c of candidates) {
      if (c === input || c.contains(input)) continue;
      const hasChildren = Array.from(c.children).some((ch: any) => {
        const t = (ch as Element).tagName.toLowerCase();
        return t !== 'svg' && t !== 'i';
      });
      if (hasChildren) continue;
      const txt = (c.textContent || '').replace(/\s+/g, ' ').trim();
      if (txt && txt.length < 120 && textRegex.test(txt)) return true;
    }
    return false;
  }

  // intl-tel-input detection: <input type="tel"> adjacent to iti__ markers.
  function detectIntlTelWidgets(): Array<{ telInput: Element; countryOpener: Element | null; wrapper: Element | null }> {
    const out: Array<{ telInput: Element; countryOpener: Element | null; wrapper: Element | null }> = [];
    const telInputs = Array.from(document.querySelectorAll('input[type="tel"]')) as Element[];
    for (const tel of telInputs) {
      let wrapper: Element | null = tel.parentElement;
      let countryOpener: Element | null = null;
      let foundIti = false;
      for (let hops = 0; wrapper && hops < 4; hops++, wrapper = wrapper.parentElement) {
        const cls = wrapper.getAttribute?.('class') || '';
        if (intlRegex.test(cls)) {
          foundIti = true;
          countryOpener = wrapper.querySelector('.iti__selected-flag') || wrapper.querySelector('[role="combobox"]');
          break;
        }
        const flagEl = wrapper.querySelector('[class*="iti__flag"], [class*="iti__selected-flag"], [class*="iti__country-container"]');
        if (flagEl) {
          foundIti = true;
          countryOpener = wrapper.querySelector('.iti__selected-flag') || wrapper.querySelector('[role="combobox"]');
          break;
        }
      }
      if (foundIti) out.push({ telInput: tel, countryOpener, wrapper });
    }
    return out;
  }

  // ------ Phase 1: intl-tel-input ---------------------------------------
  const intlWidgets = detectIntlTelWidgets();
  for (const w of intlWidgets) {
    const telSel = selectorFor(w.telInput);
    if (!telSel) continue;
    ownedInputs.add(w.telInput);
    if (w.wrapper) {
      const helpers = Array.from(w.wrapper.querySelectorAll('input[type="hidden"]')) as Element[];
      for (const h of helpers) ownedInputs.add(h);
    }
    const countrySel = w.countryOpener ? selectorFor(w.countryOpener) || '.iti__selected-flag' : '';
    const rawName = w.telInput.getAttribute('name') || w.telInput.getAttribute('id') || 'phone';
    const hasErr = errorsOnly ? hasErrorMarker(w.telInput) || (w.wrapper ? hasErrorMarker(w.wrapper) : false) : true;
    if (errorsOnly && !hasErr) continue;
    const field: PageField = {
      name: rawName,
      label: labelOf(w.telInput) || 'Phone',
      type: 'phone_intl',
      selector: telSel,
      phoneInputSelector: telSel,
      required: w.telInput.hasAttribute('required'),
    };
    if (countrySel) field.countrySelector = countrySel;
    const placeholder = w.telInput.getAttribute('placeholder');
    if (placeholder) field.placeholder = placeholder;
    if (errorsOnly) field.errorMessage = errorMessageForField(w.telInput);
    results.push(field);
  }

  // ------ Phase 2: comboboxes -------------------------------------------
  const comboboxes = Array.from(
    document.querySelectorAll('[role="combobox"], [aria-haspopup="listbox"], [aria-haspopup="true"]')
  ) as Element[];
  for (const cb of comboboxes) {
    if (consumedComboboxes.has(cb)) continue;
    let isIntlPicker = false;
    for (const w of intlWidgets) {
      if (w.countryOpener === cb || (w.wrapper && w.wrapper.contains(cb))) { isIntlPicker = true; break; }
    }
    if (isIntlPicker) { consumedComboboxes.add(cb); continue; }
    consumedComboboxes.add(cb);
    markComboboxOwnedInputs(cb);

    const opener = comboboxOpenerSelector(cb);
    if (!opener) continue;
    const hidden = findHiddenInputNear(cb);
    const primary = hidden ? selectorFor(hidden) : opener;

    const hasErr = errorsOnly ? hasErrorMarker(cb) || (hidden ? hasErrorMarker(hidden) : false) : true;
    if (errorsOnly && !hasErr) continue;

    const field: PageField = {
      name: (hidden?.getAttribute('name') || cb.getAttribute('id') || cb.getAttribute('name') || 'combobox'),
      label: comboboxLabelOf(cb) || 'Unnamed field',
      type: 'combobox',
      selector: primary || opener,
      comboboxOpener: opener,
      required: cb.hasAttribute('aria-required') || (hidden ? hidden.hasAttribute('required') : false),
    };
    if (errorsOnly) field.errorMessage = errorMessageForField(cb);

    const rendered = findRenderedListbox(cb);
    if (rendered) {
      const opts = Array.from(rendered.querySelectorAll('[role="option"]'))
        .map((o: any) => (o.textContent || '').replace(/\s+/g, ' ').trim())
        .filter(Boolean);
      if (opts.length > 0) field.options = opts;
    }
    results.push(field);
  }

  // ------ Phase 3: radio groups -----------------------------------------
  const radios = Array.from(document.querySelectorAll('input[type="radio"][name]')) as Element[];
  for (const r of radios) {
    if (ownedInputs.has(r)) continue;
    const name = r.getAttribute('name');
    if (!name) continue;
    if (consumedRadioNames.has(name)) continue;
    consumedRadioNames.add(name);
    const escName = name.replace(/"/g, '\\"');
    const members = Array.from(
      document.querySelectorAll(`input[type="radio"][name="${escName}"]`)
    ) as Element[];
    if (members.length === 0) continue;
    for (const m of members) ownedInputs.add(m);

    const hasErr = errorsOnly ? members.some(m => hasErrorMarker(m)) : true;
    if (errorsOnly && !hasErr) continue;

    const options: string[] = [];
    const optionSelectors: string[] = [];
    for (const m of members) {
      options.push(radioLabelOf(m));
      optionSelectors.push(radioSelectorFor(m, name));
    }
    const legend = findGroupLegend(r);
    const field: PageField = {
      name,
      label: legend || labelOf(r) || name,
      type: 'radio',
      selector: `[name="${escName}"]`,
      options,
      optionSelectors,
      required: members.some(m => m.hasAttribute('required')),
    };
    if (errorsOnly) {
      const withErr = members.find(m => hasErrorMarker(m)) || r;
      field.errorMessage = errorMessageForField(withErr);
    }
    results.push(field);
  }

  // ------ Phase 4: natives -----------------------------------------------
  const natives = Array.from(document.querySelectorAll('input, textarea, select')) as Element[];
  const seen = new Set<string>();
  for (const el of natives) {
    if (ownedInputs.has(el)) continue;
    const t = (el.getAttribute('type') || '').toLowerCase();
    if (t === 'hidden') continue;
    const tag = el.tagName.toLowerCase();
    if (tag === 'input' && t === 'radio') continue;
    const rawName = el.getAttribute('name') || el.getAttribute('id') || '';
    if (!rawName) continue;
    const sel = selectorFor(el);
    if (!sel) continue;
    if (seen.has(sel)) continue;
    seen.add(sel);

    const hasErr = errorsOnly ? hasErrorMarker(el) : true;
    if (errorsOnly && !hasErr) continue;

    const field: PageField = {
      name: rawName,
      label: labelOf(el) || rawName,
      type: typeOfNative(el),
      selector: sel,
      required: el.hasAttribute('required'),
    };
    const placeholder = el.getAttribute('placeholder');
    if (placeholder) field.placeholder = placeholder;
    const opts = optionsOfSelect(el);
    if (opts) field.options = opts;
    if (errorsOnly) field.errorMessage = errorMessageForField(el);
    results.push(field);
  }

  return results;
}

// Re-export the raw-shape type for tests that want to reach into it.
interface RawFieldExport extends RawField {}
export type { RawFieldExport };
