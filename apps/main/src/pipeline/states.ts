/**
 * Pipeline states — the tracker dimension for where a submitted application
 * sits in the hiring company's process. Distinct from `jobs.status`, which
 * tracks JobHunt's own apply-flow (queued → extracted → … → submitted).
 *
 * Phase 3a v1 scope: the seven canonical states below, user-editable with
 * zero workflow enforcement. Any state → any state is allowed. Gmail-driven
 * and calendar-driven auto-transitions land in Phase 3b.
 */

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

export const DEFAULT_PIPELINE_STATE: PipelineState = 'applied';

/** Human-readable labels for UI rendering. */
export const PIPELINE_LABELS: Record<PipelineState, string> = {
  applied: 'Applied',
  response: 'Response',
  phone_screen: 'Phone screen',
  onsite: 'Onsite',
  offer: 'Offer',
  rejected: 'Rejected',
  ghosted: 'Ghosted',
};

/**
 * Runtime guard — use this when data crosses a trust boundary (IPC payload,
 * SQLite row, JSON import). Anything outside the canonical set is rejected.
 */
export function isPipelineState(value: unknown): value is PipelineState {
  return typeof value === 'string' && (PIPELINE_STATES as readonly string[]).includes(value);
}

/**
 * Assert helper — throws with a clear message if the value is not canonical.
 * Repository writes call this so a bad state can never land in the DB.
 */
export function assertPipelineState(value: unknown): PipelineState {
  if (!isPipelineState(value)) {
    throw new Error(
      `Invalid pipeline_state: ${JSON.stringify(value)}. ` +
      `Expected one of: ${PIPELINE_STATES.join(', ')}.`
    );
  }
  return value;
}

/**
 * The tracker allows any canonical → canonical transition. A user who learns
 * a week later that a rejection was reversed can set offer directly, and a
 * ghosted candidate that re-engages can jump back to phone_screen. No
 * transitions are blocked in v1.
 *
 * This function exists mostly to document that fact and to give the UI a
 * single source of truth for "is this allowed?" — today it's always yes,
 * but we keep the call site so Phase 3b can tighten it without a UI rewrite.
 */
export function canTransition(from: PipelineState, to: PipelineState): boolean {
  // Both must be canonical — the type system already enforces this, but a
  // runtime check protects against callers that skipped the type.
  return isPipelineState(from) && isPipelineState(to);
}

/**
 * The conventional forward path. Advisory only — used by the UI to order
 * the dropdown and to flag "unusual" transitions (e.g., offer → phone_screen).
 * Order matters: index in this list is the default forward progression.
 */
export const CONVENTIONAL_FORWARD_PATH: readonly PipelineState[] = [
  'applied',
  'response',
  'phone_screen',
  'onsite',
  'offer',
];

/** Terminal states. Once the pipeline reaches here it usually stops. */
export const TERMINAL_STATES: readonly PipelineState[] = ['offer', 'rejected', 'ghosted'];

export function isTerminal(state: PipelineState): boolean {
  return TERMINAL_STATES.includes(state);
}

/**
 * "Unusual" = going backwards along the forward path, or leaving a terminal
 * state. The UI renders a soft warning for these but never blocks them.
 */
export function isUnusualTransition(from: PipelineState, to: PipelineState): boolean {
  if (from === to) return false;
  // Leaving a terminal state is always unusual.
  if (isTerminal(from) && !isTerminal(to)) return true;
  // Going backwards along the forward path is unusual.
  const fromIdx = CONVENTIONAL_FORWARD_PATH.indexOf(from);
  const toIdx = CONVENTIONAL_FORWARD_PATH.indexOf(to);
  if (fromIdx !== -1 && toIdx !== -1 && toIdx < fromIdx) return true;
  return false;
}
