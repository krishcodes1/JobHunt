import { test, expect } from '@playwright/test';
import { chromium } from 'playwright';
import { fillForm } from '../../apps/main/src/agent/tools/fill-form';
import { FakeAgentSession } from '../../apps/main/src/agent/session';
import path from 'node:path';

const fixtureUrl = 'file://' + path.resolve(__dirname, '../../fixtures/simple-apply-form.html');

test('fillForm fills a simple form from scripted Claude output', async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(fixtureUrl);

  const scripted = JSON.stringify({
    fills: [
      { selector: '[name="full_name"]', value: 'Kris Shroff' },
      { selector: '[name="email"]',     value: 'kris@example.com' },
      { selector: '[name="phone"]',     value: '347-555-0100' },
      { selector: '[name="linkedin"]',  value: 'https://linkedin.com/in/kris' },
      { selector: '[name="work_auth"]', value: 'Yes' },
    ],
    skip: [{ selector: '[name="why"]', reason: 'open_ended' }],
    submitButtonSelector: '#submit-btn',
  });
  const session = new FakeAgentSession(scripted);

  const out = await fillForm(session, {
    browserPage: page,
    user: {
      id: 1, name: 'Kris', email: 'kris@example.com',
      phone: '347-555-0100', location: 'NY',
      linkedin_url: 'https://linkedin.com/in/kris', github_url: '',
      portfolio_url: '', work_auth_status: 'citizen', needs_sponsorship: 'no',
      preferred_start: '', willing_to_relocate: '', pronouns: '',
      created_at: 0,
    },
    resumeMd: '# Kris\n\nExperience.',
    tailoredPdfPath: '/tmp/does-not-exist.pdf',
    jobTitle: 'SWE', jobCompany: 'Acme', jdText: 'Build backends.',
  });

  // Values landed in the page
  await expect(page.locator('[name="full_name"]')).toHaveValue('Kris Shroff');
  await expect(page.locator('[name="email"]')).toHaveValue('kris@example.com');
  await expect(page.locator('[name="phone"]')).toHaveValue('347-555-0100');
  await expect(page.locator('[name="linkedin"]')).toHaveValue('https://linkedin.com/in/kris');
  await expect(page.locator('[name="work_auth"]')).toHaveValue('Yes');

  // filled structure
  const filledLabels = out.filled.map(f => f.label);
  expect(filledLabels.some(l => /full name/i.test(l))).toBe(true);
  expect(filledLabels.some(l => /email/i.test(l))).toBe(true);

  // open-ended skipped → unfilled
  expect(out.unfilled.some(u => u.reason === 'open_ended')).toBe(true);

  // resume upload attempted → unfilled with upload_failed (nonexistent path)
  expect(out.unfilled.some(u => /resume/i.test(u.label) && /upload_failed/.test(u.reason))).toBe(true);

  expect(out.submitSelector).toBe('#submit-btn');

  await context.close();
  await browser.close();
});

test('fillForm tolerates code-fence-wrapped JSON from Claude', async () => {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(fixtureUrl);

  const inner = JSON.stringify({
    fills: [{ selector: '[name="full_name"]', value: 'Kris' }],
    skip: [],
    submitButtonSelector: '#submit-btn',
  });
  const session = new FakeAgentSession('```json\n' + inner + '\n```');

  const out = await fillForm(session, {
    browserPage: page,
    user: {
      id: 1, name: 'Kris', email: 'k@x',
      phone: '', location: '', linkedin_url: '', github_url: '',
      portfolio_url: '', work_auth_status: '', needs_sponsorship: '',
      preferred_start: '', willing_to_relocate: '', pronouns: '',
      created_at: 0,
    },
    resumeMd: '', tailoredPdfPath: '/tmp/x.pdf',
    jobTitle: 'SWE', jobCompany: 'Acme', jdText: '',
  });

  await expect(page.locator('[name="full_name"]')).toHaveValue('Kris');
  expect(out.submitSelector).toBe('#submit-btn');

  await context.close();
  await browser.close();
});
