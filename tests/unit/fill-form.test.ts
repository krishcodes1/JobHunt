import { describe, it, expect } from 'vitest';
import { parseFormFieldsFromHtml, isCoverLetterField, markdownToPlainText } from '../../apps/main/src/agent/tools/fill-form';
import fs from 'node:fs';
import path from 'node:path';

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
