import { test, expect } from '@playwright/test';
import { openPage, closeAll } from '../../apps/main/src/browser/runner';
import path from 'node:path';

test.afterAll(async () => {
  await closeAll();
});

test('opens a local fixture and extracts title', async () => {
  process.env.JOBHUNT_HEADLESS = '1';
  const fixturePath = 'file://' + path.resolve(__dirname, '../../fixtures/greenhouse-job-page.html');
  const page = await openPage(fixturePath);
  const title = await page.title();
  expect(title.length).toBeGreaterThan(0);
});
