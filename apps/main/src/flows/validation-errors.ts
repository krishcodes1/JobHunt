import type { Page } from 'playwright';
import { scanPageFields, scanPageFieldsFromHtml, type PageField } from './scan-page-fields';

/**
 * A validation-error field on the post-submit form. Historically this was a
 * standalone type; it's now a thin view over `PageField` filtered to
 * `errorsOnly: true` so the initial fill pass and the recovery pass share the
 * same detection logic.
 *
 * `combobox` covers react-select / Headless UI / any custom div+listbox
 * implementation. The renderer treats it identically to `select` (shows a
 * native <select>), but the write-side uses `comboboxOpener` to click the
 * real widget and pick an option by visible text.
 *
 * `phone_intl` covers intl-tel-input compound widgets (a `<input type="tel">`
 * paired with a country picker). Not historically emitted by the old
 * extractor; added as part of the fill-form unification. Existing ReviewPanel
 * code treats unknown types as `text` — harmless for phone fields, since the
 * tel input is fillable via the same `page.fill(selector, value)` path.
 */
export interface ValidationErrorField {
  label: string;
  selector: string;
  /** Non-optional here: every error-flagged field MUST have a message. */
  errorMessage: string;
  type: PageField['type'];
  options?: string[];
  optionSelectors?: string[];
  comboboxOpener?: string;
  /** phone_intl only. */
  countrySelector?: string;
  /** phone_intl only. */
  phoneInputSelector?: string;
}

/**
 * Scan the live page for validation-error markers. Wraps `scanPageFields`
 * with `errorsOnly: true` and strips any field missing an error message.
 *
 * Greenhouse-specific: `.field__error` wrapped around the input's container
 * is the primary signal on that ATS. React-select comboboxes wrap a
 * `.select__container--is-invalid` marker on the wrapper div.
 */
export async function extractValidationErrors(page: Page): Promise<ValidationErrorField[]> {
  const fields = await scanPageFields(page, { errorsOnly: true });
  return fields.map(toValidationError);
}

/**
 * Pure-HTML variant of `extractValidationErrors` for unit tests. Uses
 * linkedom; no `page.evaluate`, so combobox options are only scraped when
 * the listbox is pre-rendered in the fixture.
 */
export function extractValidationErrorsFromHtml(html: string): ValidationErrorField[] {
  const fields = scanPageFieldsFromHtml(html, { errorsOnly: true });
  return fields.map(toValidationError);
}

/**
 * Cast a generic `PageField` into the `ValidationErrorField` shape. The
 * scanner guarantees `errorMessage` is populated in errors-only mode, but
 * TypeScript can't see that across the boundary — default to the generic
 * fallback so we never produce an empty string.
 */
function toValidationError(f: PageField): ValidationErrorField {
  const out: ValidationErrorField = {
    label: f.label,
    selector: f.selector,
    errorMessage: f.errorMessage ?? 'This field is required',
    type: f.type,
  };
  if (f.options) out.options = f.options;
  if (f.optionSelectors) out.optionSelectors = f.optionSelectors;
  if (f.comboboxOpener) out.comboboxOpener = f.comboboxOpener;
  if (f.countrySelector) out.countrySelector = f.countrySelector;
  if (f.phoneInputSelector) out.phoneInputSelector = f.phoneInputSelector;
  return out;
}
