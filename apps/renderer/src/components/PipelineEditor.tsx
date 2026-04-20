import React, { useEffect, useMemo, useState } from 'react';
import { api } from '../ipc';
import { PIPELINE_STATES, type PipelineState } from '../types';
import { Icon } from './Icon';
import { PipelinePill } from './PipelinePill';

const LABELS: Record<PipelineState, string> = {
  applied: 'Applied',
  response: 'Response',
  phone_screen: 'Phone screen',
  onsite: 'Onsite',
  offer: 'Offer',
  rejected: 'Rejected',
  ghosted: 'Ghosted',
};

// Duplicated from main's pipeline/states.ts — see note in types.ts.
// The forward path determines "unusual transition" styling; the UI only
// warns, never blocks.
const FORWARD_PATH: PipelineState[] = ['applied', 'response', 'phone_screen', 'onsite', 'offer'];
const TERMINAL_STATES: PipelineState[] = ['offer', 'rejected', 'ghosted'];

function isUnusualTransition(from: PipelineState, to: PipelineState): boolean {
  if (from === to) return false;
  if (TERMINAL_STATES.includes(from) && !TERMINAL_STATES.includes(to)) return true;
  const fromIdx = FORWARD_PATH.indexOf(from);
  const toIdx = FORWARD_PATH.indexOf(to);
  if (fromIdx !== -1 && toIdx !== -1 && toIdx < fromIdx) return true;
  return false;
}

interface Props {
  jobId: number;
  initialState: PipelineState;
  initialNotes: string;
  initialUpdatedAt: number | null;
  /** Called after a successful save so the parent can refetch / update pills. */
  onSaved?: (next: { state: PipelineState; notes: string; updated_at: number }) => void;
}

export function PipelineEditor(props: Props) {
  const [state, setState] = useState<PipelineState>(props.initialState);
  const [notes, setNotes] = useState<string>(props.initialNotes);
  const [savedState, setSavedState] = useState<PipelineState>(props.initialState);
  const [savedNotes, setSavedNotes] = useState<string>(props.initialNotes);
  const [saving, setSaving] = useState(false);
  const [justSaved, setJustSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Re-sync if the parent reloads the job (e.g., after submit).
  useEffect(() => {
    setState(props.initialState);
    setSavedState(props.initialState);
    setNotes(props.initialNotes);
    setSavedNotes(props.initialNotes);
  }, [props.jobId, props.initialState, props.initialNotes]);

  const dirty = state !== savedState || notes !== savedNotes;
  const unusual = useMemo(
    () => dirty && isUnusualTransition(savedState, state),
    [dirty, savedState, state],
  );

  async function onSave() {
    if (!dirty) return;
    setSaving(true);
    setError(null);
    try {
      await api.job.updatePipeline({ job_id: props.jobId, state, notes });
      const nowSec = Math.floor(Date.now() / 1000);
      setSavedState(state);
      setSavedNotes(notes);
      setJustSaved(true);
      setTimeout(() => setJustSaved(false), 1800);
      props.onSaved?.({ state, notes, updated_at: nowSec });
    } catch (e: any) {
      setError(e?.message ?? String(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="jh-section">
      <div className="jh-section__title">Pipeline</div>
      <p className="jh-section__hint">
        Tracker for the hiring side — separate from apply status. Update
        whenever you hear back (or don't).
      </p>

      <div className="jh-row" style={{ marginBottom: 'var(--jh-s-3)', gap: 'var(--jh-s-2)' }}>
        <span style={{ fontSize: 13, color: 'var(--jh-text-muted)' }}>Current:</span>
        <PipelinePill state={savedState} />
        {props.initialUpdatedAt && (
          <span style={{ fontSize: 12, color: 'var(--jh-text-subtle)' }}>
            · updated {formatRelative(props.initialUpdatedAt)}
          </span>
        )}
      </div>

      <label className="jh-field">
        <span className="jh-field__label">State</span>
        <select
          className="jh-input"
          value={state}
          onChange={(e) => setState(e.target.value as PipelineState)}
          disabled={saving}
        >
          {PIPELINE_STATES.map((s) => (
            <option key={s} value={s}>{LABELS[s]}</option>
          ))}
        </select>
      </label>

      <label className="jh-field">
        <span className="jh-field__label">Notes</span>
        <textarea
          className="jh-input"
          rows={4}
          placeholder="e.g. Spoke with Jane in recruiting Tuesday, panel scheduled for May 3."
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          maxLength={2000}
          disabled={saving}
        />
      </label>

      {unusual && (
        <div className="jh-banner jh-banner--warning" role="status" style={{ marginTop: 'var(--jh-s-3)' }}>
          <span className="jh-banner__icon"><Icon.Warning /></span>
          <span className="jh-banner__body">
            Unusual transition — confirming this just logs the change, nothing is lost.
          </span>
        </div>
      )}

      {error && (
        <div className="jh-banner jh-banner--error" role="alert" style={{ marginTop: 'var(--jh-s-3)' }}>
          <span className="jh-banner__icon"><Icon.Warning /></span>
          <span className="jh-banner__body">Couldn't update pipeline: {error}</span>
          <button
            type="button"
            className="jh-banner__dismiss"
            aria-label="Dismiss error"
            onClick={() => setError(null)}
          >
            <Icon.Close size={14} />
          </button>
        </div>
      )}

      <div className="jh-save-row" style={{ marginTop: 'var(--jh-s-4)' }}>
        <button
          className="jh-btn jh-btn--primary"
          onClick={onSave}
          disabled={!dirty || saving}
        >
          {saving ? 'Saving…' : 'Update pipeline'}
        </button>
        {justSaved && (
          <span className="jh-saved-indicator">
            <Icon.Check /> Saved
          </span>
        )}
      </div>
    </section>
  );
}

function formatRelative(epochSec: number): string {
  const nowSec = Math.floor(Date.now() / 1000);
  const diff = Math.max(0, nowSec - epochSec);
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}
