import { describe, it, expect } from 'vitest';
import { matchesFilters } from '../../../apps/main/src/discovery/matcher';
import { defaultFilters, type SearchFilters } from '../../../apps/main/src/db/repositories/searches';
import type { AtsJob } from '../../../apps/main/src/discovery/types';

function job(overrides: Partial<AtsJob> = {}): AtsJob {
  return {
    external_id: '1',
    title: 'Software Engineer',
    location: 'New York, NY',
    url: 'https://example.com',
    posted_at: null,
    jd_text: null,
    ...overrides,
  };
}

function filters(overrides: Partial<SearchFilters> = {}): SearchFilters {
  return { ...defaultFilters(), ...overrides };
}

const NOW = 1_745_000_000;

describe('matcher / matchesFilters', () => {
  it('passes when all filters are empty (default search)', () => {
    expect(matchesFilters(job(), filters(), NOW)).toBe(true);
  });

  it('include_keywords: passes if title contains at least one', () => {
    const f = filters({ include_keywords: ['engineer', 'designer'] });
    expect(matchesFilters(job({ title: 'Senior Engineer' }), f, NOW)).toBe(true);
  });

  it('include_keywords: drops when none match', () => {
    const f = filters({ include_keywords: ['designer'] });
    expect(matchesFilters(job({ title: 'Senior Engineer' }), f, NOW)).toBe(false);
  });

  it('include_keywords are case-insensitive', () => {
    const f = filters({ include_keywords: ['SWE'] });
    expect(matchesFilters(job({ title: 'Swe Intern' }), f, NOW)).toBe(true);
  });

  it('exclude_keywords: any match disqualifies', () => {
    const f = filters({ include_keywords: ['engineer'], exclude_keywords: ['senior'] });
    expect(matchesFilters(job({ title: 'Senior Engineer' }), f, NOW)).toBe(false);
    expect(matchesFilters(job({ title: 'Junior Engineer' }), f, NOW)).toBe(true);
  });

  it('location_regex: must match when non-empty', () => {
    const f = filters({ location_regex: 'New York|NYC' });
    expect(matchesFilters(job({ location: 'New York, NY' }), f, NOW)).toBe(true);
    expect(matchesFilters(job({ location: 'Austin, TX' }), f, NOW)).toBe(false);
  });

  it('empty location_regex passes any location', () => {
    const f = filters({ location_regex: '' });
    expect(matchesFilters(job({ location: 'Timbuktu' }), f, NOW)).toBe(true);
  });

  it('remote_ok: bypasses location_regex when "Remote" is in the location', () => {
    const f = filters({ location_regex: 'New York', remote_ok: true });
    expect(matchesFilters(job({ location: 'Remote - US' }), f, NOW)).toBe(true);
    expect(matchesFilters(job({ location: 'Remote' }), f, NOW)).toBe(true);
  });

  it('remote_ok=false still enforces location_regex even when location says Remote', () => {
    const f = filters({ location_regex: 'New York', remote_ok: false });
    expect(matchesFilters(job({ location: 'Remote - US' }), f, NOW)).toBe(false);
  });

  it('posted_within_days: drops stale postings but keeps null posted_at', () => {
    const f = filters({ posted_within_days: 7 });
    const weekAgo = NOW - 3 * 86_400;
    const monthAgo = NOW - 30 * 86_400;
    expect(matchesFilters(job({ posted_at: weekAgo }), f, NOW)).toBe(true);
    expect(matchesFilters(job({ posted_at: monthAgo }), f, NOW)).toBe(false);
    expect(matchesFilters(job({ posted_at: null }), f, NOW)).toBe(true);
  });

  it('malformed regex drops the posting rather than throwing', () => {
    const f = filters({ location_regex: '[unclosed' });
    expect(matchesFilters(job(), f, NOW)).toBe(false);
  });
});
