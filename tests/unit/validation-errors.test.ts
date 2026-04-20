import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { extractValidationErrorsFromHtml } from '../../apps/main/src/flows/validation-errors';

const FIXTURE_PATH = path.resolve(__dirname, '../../fixtures/form-with-validation-errors.html');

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
