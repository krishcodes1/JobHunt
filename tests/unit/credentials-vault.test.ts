import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TEST_VAULT = path.join(os.tmpdir(), 'jobhunt-vault-unit-test.enc');

// Force a unique vault path for this test file.
process.env.JOBHUNT_VAULT_PATH = TEST_VAULT;

import * as vault from '../../apps/main/src/credentials/vault';

describe('credentials vault', () => {
  beforeEach(() => { try { fs.unlinkSync(TEST_VAULT); } catch { /* ignore */ } });
  afterEach(() => { try { fs.unlinkSync(TEST_VAULT); } catch { /* ignore */ } });

  it('loadAll returns {} when no file exists', async () => {
    const all = await vault.loadAll();
    expect(all).toEqual({});
  });

  it('put+get roundtrips credentials (skipped when safeStorage unavailable)', async () => {
    const available = await vault.isAvailable();
    if (!available) return; // skip — vitest runs in Node, not Electron
    await vault.put('example.com', 'kris@x', 'p@ssw0rd');
    const got = await vault.get('example.com', 'kris@x');
    expect(got?.email).toBe('kris@x');
    expect(got?.password).toBe('p@ssw0rd');
  });

  it('key() lowercases both parts', () => {
    expect(vault.key('Example.COM', 'Kris@X')).toBe('example.com|kris@x');
  });

  it('getFirstByDomain returns first match or null', async () => {
    // Synthesize a stored blob; but without safeStorage we can't write real data.
    // Ensure the null case at least works.
    const first = await vault.getFirstByDomain('nope.com');
    expect(first).toBeNull();
  });
});
