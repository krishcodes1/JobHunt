import { describe, it, expect } from 'vitest';
import {
  parseFormFieldsFromHtml,
  isCoverLetterField,
  markdownToPlainText,
  buildFillFormPrompt,
  todayIsoDate,
  type FormField,
} from '../../apps/main/src/agent/tools/fill-form';
import type { UserProfile } from '../../apps/main/src/db/repositories/users';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Minimal UserProfile with all v10 fields defaulted to empty string,
 * matching what fresh users look like in SQLite. Tests override the
 * fields they care about via `{ ...emptyProfile(), foo: 'bar' }`.
 */
function emptyProfile(): UserProfile {
  return {
    id: 1,
    name: '',
    email: '',
    phone: '',
    location: '',
    linkedin_url: '',
    github_url: '',
    portfolio_url: '',
    work_auth_status: '',
    needs_sponsorship: '',
    preferred_start: '',
    willing_to_relocate: '',
    pronouns: '',
    over_18: '',
    felony_conviction: '',
    background_check_consent: '',
    drug_test_consent: '',
    highest_education: '',
    desired_salary: '',
    years_experience: '',
    how_heard: '',
    start_date_flexibility: '',
    start_date_specific: '',
    currently_employed: '',
    current_employer: '',
    notice_period: '',
    work_mode_preference: '',
    salary_min: '',
    salary_max: '',
    salary_type: '',
    travel_willingness: '',
    availability_weekends: '',
    availability_evenings: '',
    overtime_willing: '',
    has_drivers_license: '',
    languages_spoken: '',
    created_at: 0,
  };
}

describe('parseFormFieldsFromHtml', () => {
  it('extracts labels, names, and types from a simple form', () => {
    const html = fs.readFileSync(path.join(__dirname, '../../fixtures/simple-apply-form.html'), 'utf8');
    const fields = parseFormFieldsFromHtml(html);
    const names = fields.map(f => f.name);
    expect(names).toContain('full_name');
    expect(names).toContain('email');
    expect(names).toContain('resume');
    expect(names).toContain('work_auth');
    expect(names).toContain('why');

    const resume = fields.find(f => f.name === 'resume')!;
    expect(resume.type).toBe('file');

    const workAuth = fields.find(f => f.name === 'work_auth')!;
    expect(workAuth.type).toBe('select');
    expect(workAuth.options).toContain('Yes');
    expect(workAuth.options).toContain('No');

    const why = fields.find(f => f.name === 'why')!;
    expect(why.type).toBe('textarea');

    const fullName = fields.find(f => f.name === 'full_name')!;
    expect(fullName.required).toBe(true);
    expect(fullName.label.toLowerCase()).toContain('full name');
  });

  it('uses field id when name is absent', () => {
    const html = '<form><label>Foo <input id="foo-input" type="text"></label></form>';
    const fields = parseFormFieldsFromHtml(html);
    expect(fields).toHaveLength(1);
    expect(fields[0].name).toBe('foo-input');
    expect(fields[0].selector).toBe('#foo-input');
  });

  it('skips inputs without name or id', () => {
    const html = '<form><input type="text"><input name="x" type="text"></form>';
    const fields = parseFormFieldsFromHtml(html);
    expect(fields.map(f => f.name)).toEqual(['x']);
  });
});

describe('cover-letter field detection', () => {
  it('detects a cover-letter textarea by label', () => {
    const html = '<form><label>Cover letter <textarea name="cl"></textarea></label></form>';
    const fields = parseFormFieldsFromHtml(html);
    expect(fields).toHaveLength(1);
    expect(fields[0].type).toBe('textarea');
    expect(isCoverLetterField(fields[0])).toBe(true);
  });

  it('detects a cover-letter textarea with hyphenated/mixed casing', () => {
    const html = '<form><label>Cover-Letter <textarea name="motivation"></textarea></label></form>';
    const fields = parseFormFieldsFromHtml(html);
    expect(isCoverLetterField(fields[0])).toBe(true);
  });

  it('detects a motivation-letter textarea', () => {
    const html = '<form><label>Motivation Letter <textarea name="ml"></textarea></label></form>';
    const fields = parseFormFieldsFromHtml(html);
    expect(isCoverLetterField(fields[0])).toBe(true);
  });

  it('does NOT flag an unrelated textarea as a cover-letter field', () => {
    const html = '<form><label>Why do you want this job? <textarea name="why"></textarea></label></form>';
    const fields = parseFormFieldsFromHtml(html);
    expect(isCoverLetterField(fields[0])).toBe(false);
  });

  it('detects a cover-letter file upload input', () => {
    const html = '<form><label>Cover letter (PDF) <input type="file" name="cover_file"></label></form>';
    const fields = parseFormFieldsFromHtml(html);
    expect(fields[0].type).toBe('file');
    expect(isCoverLetterField(fields[0])).toBe(true);
  });

  it('detects a cover-letter field even when only the name (not the label) matches', () => {
    const html = '<form><input name="cover_letter" type="text"></form>';
    const fields = parseFormFieldsFromHtml(html);
    expect(isCoverLetterField(fields[0])).toBe(true);
  });
});

describe('markdownToPlainText', () => {
  it('strips heading markers', () => {
    expect(markdownToPlainText('# Hello\n\n## World')).toBe('Hello\n\nWorld');
  });

  it('strips bold and italic markers', () => {
    expect(markdownToPlainText('This is **bold** and *italic* and _also italic_.')).toBe(
      'This is bold and italic and also italic.',
    );
  });

  it('strips bullet and numbered list markers', () => {
    expect(markdownToPlainText('- one\n- two\n\n1. first\n2. second')).toBe(
      'one\ntwo\n\nfirst\nsecond',
    );
  });

  it('unwraps inline links to just the text', () => {
    expect(markdownToPlainText('See [the docs](https://example.com/docs) for more.')).toBe(
      'See the docs for more.',
    );
  });

  it('collapses excessive blank lines', () => {
    expect(markdownToPlainText('a\n\n\n\nb')).toBe('a\n\nb');
  });
});

describe('todayIsoDate', () => {
  it('returns a YYYY-MM-DD date string', () => {
    const today = todayIsoDate();
    expect(today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe('buildFillFormPrompt', () => {
  // Rather than testing Claude's date-math (that's the LLM's job), we verify
  // the prompt we CONSTRUCT has everything the LLM needs: today's date in
  // the header, FORM_FIELDS with the dated options passed through, and
  // the profile JSON containing the v10 fields relevant to the scenario.
  //
  // The production fillForm() helper calls buildFillFormPrompt() directly,
  // so any bug here is immediately load-bearing.

  it('includes today\'s date in the prompt header so Claude can do date math', () => {
    const today = '2026-04-20';
    const prompt = buildFillFormPrompt(
      emptyProfile(),
      'Engineer',
      'Acme',
      'Job description',
      '# Resume',
      [],
      today,
    );
    expect(prompt).toContain(`TODAY'S DATE (for date math): ${today}`);
  });

  it('passes through a dated-options dropdown when start_date_flexibility is two_weeks', () => {
    // A Workday-style date dropdown. With today = 2026-04-20 and
    // two_weeks offset (+14 days), the target date is 2026-05-04; the
    // option closest to and >= target is "May 4, 2026".
    const today = '2026-04-20';
    const dateField: FormField = {
      name: 'start_date',
      label: 'When can you start?',
      type: 'select',
      selector: '#start-date',
      required: true,
      options: [
        'Select a date',
        'April 27, 2026',
        'May 4, 2026',
        'May 11, 2026',
        'May 18, 2026',
      ],
    };
    const profile: UserProfile = {
      ...emptyProfile(),
      start_date_flexibility: 'two_weeks',
    };

    const prompt = buildFillFormPrompt(
      profile,
      'Engineer',
      'Acme',
      'Job description',
      '# Resume',
      [dateField],
      today,
    );

    // Prompt header is date-aware.
    expect(prompt).toContain(`TODAY'S DATE (for date math): ${today}`);

    // Every dated option made it into the FORM_FIELDS payload so Claude
    // has parseable date text to work against.
    for (const opt of dateField.options!) {
      expect(prompt).toContain(opt);
    }

    // And the profile's start_date_flexibility value survived JSON
    // serialization — this is what the prompt's CATEGORY 3 rule reads.
    expect(prompt).toContain('"start_date_flexibility": "two_weeks"');

    // The rule itself lives in the prompt body.
    expect(prompt).toContain("'two_weeks'     → today + 14 days");
  });

  it('includes currently_employed + current_employer in the profile JSON', () => {
    // When the profile says the candidate IS currently employed at Acme,
    // Claude needs to see both fields in the serialized profile to answer
    // "Are you currently employed?" / "Current employer" questions.
    const profile: UserProfile = {
      ...emptyProfile(),
      currently_employed: 'yes',
      current_employer: 'Acme',
      notice_period: '2 weeks',
    };

    const prompt = buildFillFormPrompt(
      profile,
      'Engineer',
      'NewCo',
      'Job description',
      '# Resume',
      [],
    );

    // Profile JSON — all three fields present with correct values.
    expect(prompt).toContain('"currently_employed": "yes"');
    expect(prompt).toContain('"current_employer": "Acme"');
    expect(prompt).toContain('"notice_period": "2 weeks"');

    // Prompt body references these fields in the CATEGORY 4 rule.
    expect(prompt).toContain('CATEGORY 4 — CURRENT EMPLOYMENT');
    expect(prompt).toContain('profile.currently_employed');
    expect(prompt).toContain('profile.current_employer');
    expect(prompt).toContain('profile.notice_period');
  });

  it('surfaces combobox field + its options in FORM_FIELDS so Claude can pick', () => {
    // This mirrors the real Greenhouse pattern: every "Yes/No" question
    // renders as a combobox, not a native <select>. The prompt must
    // expose the field type AND its options so Claude has something to
    // match against; otherwise it'll fall back to typing into a search
    // input that does nothing.
    const combobox: FormField = {
      name: 'sponsor_needed',
      label: 'Will you now or in the future require sponsorship?',
      type: 'combobox',
      selector: '[name="sponsor_needed"]',
      comboboxOpener: '#react-select-2-input',
      options: ['Yes', 'No'],
    };
    const prompt = buildFillFormPrompt(
      { ...emptyProfile(), needs_sponsorship: 'no' },
      'Engineer',
      'Acme',
      'Job description',
      '# Resume',
      [combobox],
    );

    // Type + options survive JSON serialization.
    expect(prompt).toContain('"type": "combobox"');
    expect(prompt).toContain('"Yes"');
    expect(prompt).toContain('"No"');
    expect(prompt).toContain('Will you now or in the future require sponsorship');
    // The prompt body explains how to treat combobox options.
    expect(prompt).toContain('combobox');
    expect(prompt).toContain('DROPDOWN MATCHING');
  });

  it('surfaces radio group + its options in FORM_FIELDS', () => {
    const radio: FormField = {
      name: 'work_auth',
      label: 'Are you legally authorized to work in the US?',
      type: 'radio',
      selector: '[name="work_auth"]',
      options: ['Yes', 'No'],
      optionSelectors: [
        'input[type="radio"][name="work_auth"][value="yes"]',
        'input[type="radio"][name="work_auth"][value="no"]',
      ],
    };
    const prompt = buildFillFormPrompt(
      { ...emptyProfile(), work_auth_status: 'citizen' },
      'Engineer',
      'Acme',
      'Job description',
      '# Resume',
      [radio],
    );
    expect(prompt).toContain('"type": "radio"');
    expect(prompt).toContain('Are you legally authorized to work');
    // The per-option selectors are included so the payload is complete,
    // even though Claude doesn't use them directly — the caller does.
    expect(prompt).toContain('input[type=\\"radio\\"][name=\\"work_auth\\"][value=\\"yes\\"]');
  });

  it('surfaces phone_intl with phoneInputSelector and countrySelector', () => {
    const phone: FormField = {
      name: 'phone',
      label: 'Phone',
      type: 'phone_intl',
      selector: '#phone',
      phoneInputSelector: '#phone',
      countrySelector: '.iti__selected-flag',
    };
    const prompt = buildFillFormPrompt(
      { ...emptyProfile(), phone: '347-555-0100' },
      'Engineer',
      'Acme',
      '',
      '',
      [phone],
    );
    expect(prompt).toContain('"type": "phone_intl"');
    expect(prompt).toContain('"phoneInputSelector": "#phone"');
    expect(prompt).toContain('"countrySelector": ".iti__selected-flag"');
    // Prompt body describes phone_intl so Claude knows to emit just the number.
    expect(prompt).toContain('phone_intl');
  });

  it('SYSTEM prompt carries the new FIELD TYPES section and the combobox-vs-select note', () => {
    const prompt = buildFillFormPrompt(emptyProfile(), 'X', 'Y', '', '', []);
    expect(prompt).toContain('FIELD TYPES');
    expect(prompt).toContain('combobox: custom dropdown');
    expect(prompt).toContain('CRITICAL — combobox vs select');
  });
});
