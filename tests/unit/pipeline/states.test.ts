import { describe, it, expect } from 'vitest';
import {
  PIPELINE_STATES,
  DEFAULT_PIPELINE_STATE,
  isPipelineState,
  assertPipelineState,
  canTransition,
  isTerminal,
  isUnusualTransition,
  TERMINAL_STATES,
  type PipelineState,
} from '../../../apps/main/src/pipeline/states';

describe('pipeline states', () => {
  it('exposes exactly the seven canonical states', () => {
    expect(PIPELINE_STATES).toEqual([
      'applied',
      'response',
      'phone_screen',
      'onsite',
      'offer',
      'rejected',
      'ghosted',
    ]);
    expect(PIPELINE_STATES).toHaveLength(7);
  });

  it("defaults to 'applied' — the state set automatically on first submit", () => {
    expect(DEFAULT_PIPELINE_STATE).toBe('applied');
  });

  it('flags terminal states', () => {
    expect(TERMINAL_STATES).toEqual(['offer', 'rejected', 'ghosted']);
    expect(isTerminal('offer')).toBe(true);
    expect(isTerminal('rejected')).toBe(true);
    expect(isTerminal('ghosted')).toBe(true);
    expect(isTerminal('applied')).toBe(false);
    expect(isTerminal('phone_screen')).toBe(false);
  });

  describe('isPipelineState', () => {
    it('accepts every canonical state', () => {
      for (const s of PIPELINE_STATES) {
        expect(isPipelineState(s)).toBe(true);
      }
    });

    it('rejects non-canonical strings and non-strings', () => {
      expect(isPipelineState('accepted')).toBe(false);
      expect(isPipelineState('')).toBe(false);
      expect(isPipelineState('APPLIED')).toBe(false); // case sensitive
      expect(isPipelineState(null)).toBe(false);
      expect(isPipelineState(undefined)).toBe(false);
      expect(isPipelineState(42)).toBe(false);
      expect(isPipelineState({})).toBe(false);
    });
  });

  describe('assertPipelineState', () => {
    it('returns the value narrowed for canonical input', () => {
      expect(assertPipelineState('offer')).toBe('offer');
    });

    it('throws a helpful error for bad input', () => {
      expect(() => assertPipelineState('accepted')).toThrow(/Invalid pipeline_state/);
      expect(() => assertPipelineState('')).toThrow(/Invalid pipeline_state/);
      expect(() => assertPipelineState(null)).toThrow(/Invalid pipeline_state/);
    });
  });

  describe('canTransition — free-form tracker', () => {
    it('allows every canonical → canonical pair, including identity and "backwards"', () => {
      // The tracker is a recording tool, not a workflow engine. All 49 pairs
      // (7×7) must be allowed so a user can freely correct past entries,
      // re-engage after a ghost, or walk a rescinded offer back.
      for (const from of PIPELINE_STATES) {
        for (const to of PIPELINE_STATES) {
          expect(
            canTransition(from as PipelineState, to as PipelineState),
            `expected ${from} → ${to} to be allowed`,
          ).toBe(true);
        }
      }
    });

    it('rejects transitions involving non-canonical states', () => {
      expect(canTransition('applied', 'bogus' as PipelineState)).toBe(false);
      expect(canTransition('bogus' as PipelineState, 'applied')).toBe(false);
    });
  });

  describe('isUnusualTransition — advisory only', () => {
    it('treats identity as not unusual', () => {
      for (const s of PIPELINE_STATES) {
        expect(isUnusualTransition(s as PipelineState, s as PipelineState)).toBe(false);
      }
    });

    it('treats the standard forward path as not unusual', () => {
      expect(isUnusualTransition('applied', 'response')).toBe(false);
      expect(isUnusualTransition('response', 'phone_screen')).toBe(false);
      expect(isUnusualTransition('phone_screen', 'onsite')).toBe(false);
      expect(isUnusualTransition('onsite', 'offer')).toBe(false);
    });

    it('treats skipping forward (e.g. applied → onsite) as not unusual — real flows skip', () => {
      expect(isUnusualTransition('applied', 'onsite')).toBe(false);
      expect(isUnusualTransition('applied', 'offer')).toBe(false);
      expect(isUnusualTransition('response', 'onsite')).toBe(false);
    });

    it('flags going backwards along the forward path as unusual', () => {
      expect(isUnusualTransition('onsite', 'phone_screen')).toBe(true);
      expect(isUnusualTransition('phone_screen', 'applied')).toBe(true);
      expect(isUnusualTransition('response', 'applied')).toBe(true);
    });

    it('flags leaving a terminal state back to an earlier non-terminal', () => {
      expect(isUnusualTransition('rejected', 'phone_screen')).toBe(true);
      expect(isUnusualTransition('ghosted', 'response')).toBe(true);
      expect(isUnusualTransition('offer', 'phone_screen')).toBe(true);
    });

    it('transitions between terminal states are not unusual (terminal → terminal)', () => {
      // e.g. thought it was an offer, turned out to be rejected; or wrote it
      // off as ghosted then got an explicit rejection email.
      expect(isUnusualTransition('offer', 'rejected')).toBe(false);
      expect(isUnusualTransition('rejected', 'ghosted')).toBe(false);
      expect(isUnusualTransition('ghosted', 'rejected')).toBe(false);
    });

    it('non-terminal → terminal is never unusual (offer/rejected/ghosted are natural endpoints)', () => {
      expect(isUnusualTransition('onsite', 'rejected')).toBe(false);
      expect(isUnusualTransition('phone_screen', 'ghosted')).toBe(false);
      expect(isUnusualTransition('applied', 'rejected')).toBe(false);
    });
  });
});
