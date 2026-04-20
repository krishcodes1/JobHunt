import type { AtsAdapter, AtsJob } from '../types';

/**
 * Ashby adapter stub. The full implementation is deferred to Phase 2a v1.5
 * because Ashby boards are less common in the user's target set and the v1
 * slice is about Greenhouse + Lever only.
 *
 * Returning an empty array means adding an Ashby company to a search is a
 * no-op rather than a runtime error — the UI still lets the user queue one,
 * it just never yields matches until this adapter lands.
 */
export class AshbyAdapter implements AtsAdapter {
  readonly name = 'ashby' as const;
  async listJobs(_companySlug: string): Promise<AtsJob[]> {
    return [];
  }
}
