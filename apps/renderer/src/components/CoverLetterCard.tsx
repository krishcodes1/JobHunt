import React, { useEffect, useState } from 'react';
import { api } from '../ipc';
import { MarkdownEditor } from './MarkdownEditor';
import { Icon } from './Icon';

type Tone = 'neutral' | 'enthusiastic' | 'concise';

interface Props {
  applicationId: number;
  initialMd: string | null;
}

/**
 * Cover-letter card rendered above the tailored-resume block in the Review
 * panel. The letter is generated during the apply flow (in parallel with
 * tailor-resume) and lives on `applications.cover_letter_md`. This card lets
 * the user edit it, regenerate at a different tone, copy to clipboard, and
 * persist edits back to the database.
 *
 * Regeneration is intentionally stubbed in Phase 6a — the IPC surface for
 * `application:regenerateCoverLetter` is out of scope for this slice. The
 * button renders but is disabled with a tooltip; copy/edit/save land in v1.
 */
export function CoverLetterCard({ applicationId, initialMd }: Props) {
  const [md, setMd] = useState<string>(initialMd ?? '');
  const [dirty, setDirty] = useState<boolean>(false);
  const [tone, setTone] = useState<Tone>('neutral');
  const [saving, setSaving] = useState<boolean>(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [copyState, setCopyState] = useState<'idle' | 'copied'>('idle');

  useEffect(() => {
    setMd(initialMd ?? '');
    setDirty(false);
  }, [initialMd]);

  // No letter was generated (apply failed the cover-letter step). Render a
  // compact empty-state card rather than an empty editor; the user can still
  // submit without one.
  if (!initialMd && !md) {
    return (
      <section className="jh-section">
        <div className="jh-section__title">Cover letter</div>
        <p className="jh-section__hint">
          No cover letter was generated for this application. You can draft one
          manually after submit, or re-run apply to try again.
        </p>
      </section>
    );
  }

  async function handleSave() {
    setSaving(true); setSaveError(null);
    try {
      await api.application.updateCoverLetter({
        application_id: applicationId,
        cover_letter_md: md,
      });
      setDirty(false);
    } catch (e: any) {
      setSaveError(e?.message ?? String(e));
    } finally {
      setSaving(false);
    }
  }

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(md);
      setCopyState('copied');
      setTimeout(() => setCopyState('idle'), 1500);
    } catch {
      // Clipboard can fail in Electron if the window lacks focus; surface a
      // non-fatal save-error so the user sees something happened.
      setSaveError('Copy failed — try again.');
    }
  }

  return (
    <section className="jh-section">
      <div className="jh-section__title">Cover letter</div>
      <p className="jh-section__hint">
        Draft generated from your resume and the job description. Edit below,
        then save — or copy it to paste into the application form yourself.
      </p>

      <div className="jh-row" style={{ gap: 'var(--jh-s-3)', marginBottom: 'var(--jh-s-3)', alignItems: 'center' }}>
        <label style={{ fontSize: 13, color: 'var(--jh-text-muted)' }}>
          Tone:{' '}
          <select
            className="jh-input"
            style={{ width: 'auto', display: 'inline-block' }}
            value={tone}
            onChange={e => setTone(e.target.value as Tone)}
          >
            <option value="neutral">Neutral</option>
            <option value="enthusiastic">Enthusiastic</option>
            <option value="concise">Concise</option>
          </select>
        </label>

        <button
          type="button"
          className="jh-btn jh-btn--ghost"
          disabled
          title="Regenerate is available once the cover-letter agent tool is wired into submit (Phase 6a+)"
        >
          Regenerate
        </button>
      </div>

      <MarkdownEditor
        value={md}
        onChange={v => { setMd(v); setDirty(true); }}
        height={320}
      />

      <div className="jh-save-row" style={{ marginTop: 'var(--jh-s-3)', gap: 'var(--jh-s-2)' }}>
        <button
          type="button"
          className="jh-btn jh-btn--ghost"
          onClick={handleCopy}
        >
          {copyState === 'copied' ? <><Icon.Check /> Copied</> : 'Copy to clipboard'}
        </button>
        <button
          type="button"
          className="jh-btn jh-btn--primary"
          onClick={handleSave}
          disabled={!dirty || saving}
        >
          {saving ? 'Saving…' : dirty ? 'Save edits' : 'Saved'}
        </button>
      </div>

      {saveError && (
        <div className="jh-banner jh-banner--error" role="alert" style={{ marginTop: 'var(--jh-s-3)' }}>
          <span className="jh-banner__icon"><Icon.Warning /></span>
          <span className="jh-banner__body">{saveError}</span>
          <button
            type="button"
            className="jh-banner__dismiss"
            aria-label="Dismiss error"
            onClick={() => setSaveError(null)}
          >
            <Icon.Close size={14} />
          </button>
        </div>
      )}
    </section>
  );
}
