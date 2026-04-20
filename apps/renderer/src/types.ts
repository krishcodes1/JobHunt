// Pipeline states — kept in sync with apps/main/src/pipeline/states.ts.
// Duplicated here (not imported) because the renderer doesn't cross the
// main-process boundary at build time. If you edit one, edit the other.
export const PIPELINE_STATES = [
  'applied',
  'response',
  'phone_screen',
  'onsite',
  'offer',
  'rejected',
  'ghosted',
] as const;
export type PipelineState = typeof PIPELINE_STATES[number];

export interface Job {
  id: number;
  user_id: number;
  url: string;
  title: string | null;
  company: string | null;
  jd_text: string | null;
  source: string;
  status: string;
  pipeline_state: PipelineState;
  pipeline_notes: string;
  pipeline_updated_at: number | null;
  created_at: number;
}
