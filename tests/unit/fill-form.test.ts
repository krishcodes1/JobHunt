import { describe, it, expect } from 'vitest';
import { parseFormFieldsFromHtml } from '../../apps/main/src/agent/tools/fill-form';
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
