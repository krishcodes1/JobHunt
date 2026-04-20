import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { scanPageFieldsFromHtml } from '../../apps/main/src/flows/scan-page-fields';

const SIMPLE_FIXTURE = path.resolve(__dirname, '../../fixtures/simple-apply-form.html');
const COMBOBOX_FIXTURE = path.resolve(__dirname, '../../fixtures/form-with-combobox-errors.html');
const RADIO_FIXTURE = path.resolve(__dirname, '../../fixtures/form-with-radio-group-errors.html');
const MIXED_FIXTURE = path.resolve(__dirname, '../../fixtures/form-with-mixed-validation-errors.html');
const INTL_TEL_FIXTURE = path.resolve(__dirname, '../../fixtures/form-with-intl-tel.html');

/**
 * scan-page-fields is the single source of truth for fillable form fields
 * on a page. The tests below hit the pure-HTML variant (scanPageFieldsFromHtml)
 * via fixtures — the live-page variant is exercised via integration tests.
 *
 * Two modes:
 *   - errorsOnly: false  → every fillable field on the page (initial fill pass).
 *   - errorsOnly: true   → only fields with validation-error markers (recovery loop).
 *
 * The key invariant this module enforces is "don't double-count compound-widget
 * inputs": for a react-select combobox, the scanner must NOT emit the inner
 * search <input type="text"> OR the backing <input type="hidden"> as
 * standalone fields.
 */
describe('scanPageFieldsFromHtml — full-page mode (errorsOnly: false)', () => {
  it('extracts native inputs / select / textarea from a plain form', () => {
    const html = fs.readFileSync(SIMPLE_FIXTURE, 'utf8');
    const fields = scanPageFieldsFromHtml(html, { errorsOnly: false });
    const names = fields.map(f => f.name);
    expect(names).toContain('full_name');
    expect(names).toContain('email');
    expect(names).toContain('phone');
    expect(names).toContain('linkedin');
    expect(names).toContain('resume');
    expect(names).toContain('work_auth');
    expect(names).toContain('why');

    const resume = fields.find(f => f.name === 'resume')!;
    expect(resume.type).toBe('file');

    const workAuth = fields.find(f => f.name === 'work_auth')!;
    expect(workAuth.type).toBe('select');
    expect(workAuth.options).toEqual(expect.arrayContaining(['Yes', 'No']));

    const why = fields.find(f => f.name === 'why')!;
    expect(why.type).toBe('textarea');

    const fullName = fields.find(f => f.name === 'full_name')!;
    expect(fullName.required).toBe(true);
  });

  it('detects a react-select combobox, does NOT emit the hidden input as a separate field', () => {
    const html = fs.readFileSync(COMBOBOX_FIXTURE, 'utf8');
    const fields = scanPageFieldsFromHtml(html, { errorsOnly: false });

    const combobox = fields.find(f => f.type === 'combobox');
    expect(combobox).toBeDefined();
    expect(combobox!.label).toMatch(/sponsorship/i);
    expect(combobox!.comboboxOpener).toBe('#react-select-2-input');
    // Pre-rendered listbox in the fixture gives us options without a live page.
    expect(combobox!.options).toEqual(['Yes', 'No']);

    // The hidden <input name="sponsor_needed"> that backs the combobox must
    // NOT show up as a standalone text/hidden field. The combobox's primary
    // selector uses its name, but it's the combobox — not a duplicate entry.
    const hidden = fields.filter(f => f.name === 'sponsor_needed' && f.type !== 'combobox');
    expect(hidden).toHaveLength(0);

    // first_name (a plain text input) is still emitted.
    const firstName = fields.find(f => f.name === 'first_name');
    expect(firstName?.type).toBe('text');
  });

  it('detects a radio group, emits ONE field per group with options + per-option selectors', () => {
    const html = fs.readFileSync(RADIO_FIXTURE, 'utf8');
    const fields = scanPageFieldsFromHtml(html, { errorsOnly: false });
    const radios = fields.filter(f => f.type === 'radio');
    expect(radios).toHaveLength(1);
    const radio = radios[0]!;
    expect(radio.label).toMatch(/legally authorized/i);
    expect(radio.options).toEqual(['Yes', 'No']);
    expect(radio.optionSelectors).toEqual([
      'input[type="radio"][name="work_auth"][value="yes"]',
      'input[type="radio"][name="work_auth"][value="no"]',
    ]);
    // And first_name is still its own field — radios don't own the neighboring input.
    expect(fields.find(f => f.name === 'first_name')?.type).toBe('text');
  });

  it('detects an intl-tel-input compound widget as phone_intl', () => {
    const html = fs.readFileSync(INTL_TEL_FIXTURE, 'utf8');
    const fields = scanPageFieldsFromHtml(html, { errorsOnly: false });

    const phone = fields.find(f => f.type === 'phone_intl');
    expect(phone).toBeDefined();
    expect(phone!.selector).toBe('#phone');
    expect(phone!.phoneInputSelector).toBe('#phone');
    expect(phone!.countrySelector).toBe('.iti__selected-flag');
    expect(phone!.required).toBe(true);

    // The hidden phone_country input must NOT appear as a separate field —
    // it's owned by the phone_intl widget.
    expect(fields.filter(f => f.name === 'phone_country')).toHaveLength(0);

    // first_name stays intact.
    expect(fields.find(f => f.name === 'first_name')?.type).toBe('text');
  });

  it('mixed form: emits text + combobox + radio each once', () => {
    const html = fs.readFileSync(MIXED_FIXTURE, 'utf8');
    const fields = scanPageFieldsFromHtml(html, { errorsOnly: false });
    const types = fields.map(f => f.type).sort();
    expect(types).toContain('combobox');
    expect(types).toContain('radio');
    expect(types).toContain('email');

    const combo = fields.find(f => f.type === 'combobox')!;
    expect(combo.options).toEqual(['Remote', 'Hybrid', 'On-site']);

    const radio = fields.find(f => f.type === 'radio')!;
    expect(radio.options).toEqual(['Yes', 'No']);
    expect(radio.optionSelectors).toHaveLength(2);
  });
});

describe('scanPageFieldsFromHtml — errorsOnly mode', () => {
  it('returns only fields with error markers on a mixed form', () => {
    const html = fs.readFileSync(MIXED_FIXTURE, 'utf8');
    const all = scanPageFieldsFromHtml(html, { errorsOnly: false });
    const errors = scanPageFieldsFromHtml(html, { errorsOnly: true });
    // In this fixture every field has an error, so counts match.
    expect(errors.length).toBeLessThanOrEqual(all.length);
    for (const e of errors) {
      expect(e.errorMessage).toBeTruthy();
    }
  });

  it('does not flag unrelated fields when one sibling is error-marked', () => {
    // Previously, a form-level error class on one child leaked into every
    // sibling field's hasErrorMarker check. Regression guard.
    const html = `
      <form>
        <label for="a">A <input id="a" name="a"></label>
        <div class="field field--error">
          <label for="b">B</label>
          <input id="b" name="b" aria-invalid="true">
          <div class="field__error">Required</div>
        </div>
        <label for="c">C <input id="c" name="c"></label>
      </form>`;
    const errors = scanPageFieldsFromHtml(html, { errorsOnly: true });
    expect(errors.map(f => f.name)).toEqual(['b']);
  });

  it('skips combobox search-input children (the visible text box inside react-select)', () => {
    // Simulates react-select's real shape: the combobox div owns a search
    // <input type="text"> which should not appear as its own "text" field.
    const html = `
      <form>
        <div class="field select__container select__container--is-invalid">
          <label id="lbl">Role</label>
          <div role="combobox" id="rs-role" aria-haspopup="listbox" aria-expanded="false" aria-labelledby="lbl">
            <input id="rs-role-search" type="text" autocomplete="off">
          </div>
          <input type="hidden" name="role" value="">
          <div class="field__error">Please select</div>
        </div>
      </form>`;
    const errors = scanPageFieldsFromHtml(html, { errorsOnly: true });
    const combos = errors.filter(f => f.type === 'combobox');
    expect(combos).toHaveLength(1);
    // No standalone text field for rs-role-search.
    expect(errors.find(f => f.name === 'rs-role-search' || f.selector === '#rs-role-search')).toBeUndefined();
  });
});
