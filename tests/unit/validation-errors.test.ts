import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { extractValidationErrorsFromHtml } from '../../apps/main/src/flows/validation-errors';

const FIXTURE_PATH = path.resolve(__dirname, '../../fixtures/form-with-validation-errors.html');
const COMBOBOX_FIXTURE = path.resolve(__dirname, '../../fixtures/form-with-combobox-errors.html');
const RADIO_FIXTURE = path.resolve(__dirname, '../../fixtures/form-with-radio-group-errors.html');
const MIXED_FIXTURE = path.resolve(__dirname, '../../fixtures/form-with-mixed-validation-errors.html');

describe('extractValidationErrorsFromHtml (Greenhouse-style fixture)', () => {
  const html = fs.readFileSync(FIXTURE_PATH, 'utf8');

  it('flags exactly the two fields with error markers', () => {
    const errors = extractValidationErrorsFromHtml(html);
    // email (aria-invalid + .field__error message) and work_auth (.input--error select)
    const labels = errors.map(e => e.label);
    expect(labels).toContain('Email');
    expect(labels.some(l => l.startsWith('Authorized to work'))).toBe(true);
    // First-name (no errors) and Phone (no errors) should NOT appear.
    expect(labels.find(l => l.toLowerCase().includes('first name'))).toBeUndefined();
    expect(labels.find(l => l.toLowerCase().includes('phone'))).toBeUndefined();
  });

  it('captures the error message text verbatim', () => {
    const errors = extractValidationErrorsFromHtml(html);
    const email = errors.find(e => e.label === 'Email');
    expect(email?.errorMessage).toBe('This field is required');
    const select = errors.find(e => e.label?.startsWith('Authorized to work'));
    expect(select?.errorMessage).toMatch(/please select an option|this field is required/i);
  });

  it('produces a valid CSS selector per field', () => {
    const errors = extractValidationErrorsFromHtml(html);
    const email = errors.find(e => e.label === 'Email');
    expect(email?.selector).toBe('#email');
    const select = errors.find(e => e.label?.startsWith('Authorized to work'));
    expect(select?.selector).toBe('#work_auth');
  });

  it('includes options[] for selects', () => {
    const errors = extractValidationErrorsFromHtml(html);
    const select = errors.find(e => e.label?.startsWith('Authorized to work'));
    expect(select?.type).toBe('select');
    expect(select?.options).toEqual(expect.arrayContaining(['Yes', 'No']));
  });

  it('infers a sensible type for text/email inputs', () => {
    const errors = extractValidationErrorsFromHtml(html);
    const email = errors.find(e => e.label === 'Email');
    expect(email?.type).toBe('email');
  });
});

describe('extractValidationErrorsFromHtml (empty / malformed)', () => {
  it('returns [] for a form with no error markers', () => {
    const html = `
      <form>
        <label for="a">A <input id="a" name="a"></label>
        <label for="b">B <input id="b" name="b"></label>
        <button type="submit">Submit</button>
      </form>`;
    expect(extractValidationErrorsFromHtml(html)).toEqual([]);
  });

  it('returns [] for an empty document', () => {
    expect(extractValidationErrorsFromHtml('<html><body></body></html>')).toEqual([]);
  });

  it('ignores error-class nodes that have no nearby input', () => {
    const html = `<div class="banner error">Something broke</div>`;
    expect(extractValidationErrorsFromHtml(html)).toEqual([]);
  });

  it('matches "Please select" even without class markers', () => {
    const html = `
      <div>
        <label for="country">Country</label>
        <select id="country" name="country"><option>USA</option></select>
        <span>Please select an option</span>
      </div>`;
    const errors = extractValidationErrorsFromHtml(html);
    expect(errors.length).toBe(1);
    expect(errors[0].label).toBe('Country');
    expect(errors[0].errorMessage).toMatch(/please select/i);
  });
});

describe('extractValidationErrorsFromHtml (react-select combobox)', () => {
  const html = fs.readFileSync(COMBOBOX_FIXTURE, 'utf8');

  it('emits a single combobox field — the native first_name input is unflagged', () => {
    const errors = extractValidationErrorsFromHtml(html);
    // Only the combobox is flagged; `first_name` (no error marker) must not appear.
    expect(errors.find(e => e.label === 'First name')).toBeUndefined();
    const combo = errors.find(e => e.type === 'combobox');
    expect(combo).toBeDefined();
  });

  it('type is combobox with a non-empty comboboxOpener', () => {
    const [combo] = extractValidationErrorsFromHtml(html).filter(e => e.type === 'combobox');
    expect(combo.type).toBe('combobox');
    expect(combo.comboboxOpener).toBeTruthy();
    // React-select renders the combobox as `div[role="combobox"]` with its own id.
    expect(combo.comboboxOpener).toBe('#react-select-2-input');
  });

  it('primary selector falls back to the hidden input backing the combobox', () => {
    const [combo] = extractValidationErrorsFromHtml(html).filter(e => e.type === 'combobox');
    // Hidden input has `name="sponsor_needed"` but no id → selector is [name=…].
    expect(combo.selector).toBe('[name="sponsor_needed"]');
  });

  it('label prefers aria-labelledby', () => {
    const [combo] = extractValidationErrorsFromHtml(html).filter(e => e.type === 'combobox');
    expect(combo.label).toMatch(/sponsorship/i);
  });

  it('populates options when the listbox is pre-rendered in the DOM', () => {
    const [combo] = extractValidationErrorsFromHtml(html).filter(e => e.type === 'combobox');
    // Pre-rendered listbox means the HTML-only variant can still scrape options.
    expect(combo.options).toEqual(['Yes', 'No']);
  });

  it('captures the error message from the adjacent error node', () => {
    const [combo] = extractValidationErrorsFromHtml(html).filter(e => e.type === 'combobox');
    expect(combo.errorMessage).toMatch(/please select/i);
  });

  it('documents the limitation: without a live page, a closed menu yields no options', () => {
    // Simulate Greenhouse in its natural state: no pre-rendered listbox.
    const closedHtml = `
      <form>
        <div class="field select__container--is-invalid">
          <label id="lbl">Work authorization</label>
          <div role="combobox" id="react-select-5-input" aria-haspopup="listbox" aria-expanded="false" aria-labelledby="lbl"></div>
          <input aria-hidden="true" type="hidden" name="auth" value="">
          <div class="field__error">This field is required</div>
        </div>
      </form>`;
    const [combo] = extractValidationErrorsFromHtml(closedHtml).filter(e => e.type === 'combobox');
    expect(combo).toBeDefined();
    expect(combo.type).toBe('combobox');
    expect(combo.options).toBeUndefined();
    expect(combo.comboboxOpener).toBe('#react-select-5-input');
  });
});

describe('extractValidationErrorsFromHtml (radio group)', () => {
  const html = fs.readFileSync(RADIO_FIXTURE, 'utf8');

  it('emits exactly one field for the whole radio group', () => {
    const errors = extractValidationErrorsFromHtml(html);
    // First name is not flagged; only the radio group is.
    expect(errors.length).toBe(1);
    expect(errors[0].type).toBe('radio');
  });

  it('uses the <legend> for the group label', () => {
    const [radio] = extractValidationErrorsFromHtml(html);
    expect(radio.label).toMatch(/legally authorized/i);
  });

  it('collects options in DOM order with matching optionSelectors', () => {
    const [radio] = extractValidationErrorsFromHtml(html);
    expect(radio.options).toEqual(['Yes', 'No']);
    expect(radio.optionSelectors).toBeDefined();
    expect(radio.optionSelectors).toHaveLength(2);
    // Each optionSelector targets a specific [name][value] pair.
    expect(radio.optionSelectors?.[0]).toBe('input[type="radio"][name="work_auth"][value="yes"]');
    expect(radio.optionSelectors?.[1]).toBe('input[type="radio"][name="work_auth"][value="no"]');
  });

  it('primary selector points at the name attribute (not an individual radio)', () => {
    const [radio] = extractValidationErrorsFromHtml(html);
    expect(radio.selector).toBe('[name="work_auth"]');
  });

  it('captures the adjacent error message', () => {
    const [radio] = extractValidationErrorsFromHtml(html);
    expect(radio.errorMessage).toMatch(/this field is required/i);
  });
});

describe('extractValidationErrorsFromHtml (mixed form: text + combobox + radio)', () => {
  const html = fs.readFileSync(MIXED_FIXTURE, 'utf8');

  it('returns three fields, one per kind', () => {
    const errors = extractValidationErrorsFromHtml(html);
    expect(errors).toHaveLength(3);
    const types = errors.map(e => e.type).sort();
    expect(types).toEqual(['combobox', 'email', 'radio']);
  });

  it('text + combobox + radio each have the right shape', () => {
    const errors = extractValidationErrorsFromHtml(html);
    const text = errors.find(e => e.type === 'email')!;
    expect(text.selector).toBe('#email');
    expect(text.options).toBeUndefined();
    const combo = errors.find(e => e.type === 'combobox')!;
    expect(combo.comboboxOpener).toBe('#react-select-mode');
    expect(combo.options).toEqual(['Remote', 'Hybrid', 'On-site']);
    const radio = errors.find(e => e.type === 'radio')!;
    expect(radio.options).toEqual(['Yes', 'No']);
    expect(radio.optionSelectors).toHaveLength(2);
  });
});
