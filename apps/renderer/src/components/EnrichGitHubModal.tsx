import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api, type EnrichFragment, type EnrichSuggestion } from '../ipc';
import { Icon } from './Icon';

/**
 * Two-step wizard: enter a GitHub username (pre-filled from `users.github_url`)
 * and — after the fetch resolves — preview each proposed bullet, toggle
 * individual suggestions on/off, and click Apply to merge the selected set
 * into the editor state. This modal never writes to the DB.
 */
type Step = 'source' | 'fetching' | 'preview' | 'error';

interface Props {
  /** null = modal closed. */
  open: boolean;
  /** Pre-filled in the input from the profile's github_url. */
  defaultUsername: string;
  /** Called with the user's selected suggestions once they hit Apply. Merging
   *  into editor state is the parent's responsibility. */
  onApply: (fragment: EnrichFragment, acceptedIds: string[]) => void;
  onClose: () => void;
}

/** Derive a login from a URL like `https://github.com/kris`. Returns the input
 *  trimmed if it doesn't look like a URL. */
function deriveLogin(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return '';
  try {
    const u = new URL(trimmed);
    if (!/github\.com$/i.test(u.hostname)) return trimmed;
    const segs = u.pathname.split('/').filter(Boolean);
    return segs[0] ?? '';
  } catch {
    return trimmed.replace(/^@/, '');
  }
}

export function EnrichGitHubModal({ open, defaultUsername, onApply, onClose }: Props) {
  const [step, setStep] = useState<Step>('source');
  const [username, setUsername] = useState('');
  const [fragment, setFragment] = useState<EnrichFragment | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const firstInputRef = useRef<HTMLInputElement>(null);

  // Reset state every time the modal opens with a fresh username.
  useEffect(() => {
    if (!open) return;
    setStep('source');
    setUsername(deriveLogin(defaultUsername));
    setFragment(null);
    setSelected(new Set());
    setError(null);
    setTimeout(() => firstInputRef.current?.focus(), 50);
  }, [open, defaultUsername]);

  // ESC closes the modal — matching CredentialModal's behavior.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); onClose(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  async function handleFetch(e: React.FormEvent) {
    e.preventDefault();
    const login = deriveLogin(username);
    if (!login) {
      setError('Enter your GitHub username.');
      return;
    }
    setStep('fetching');
    setError(null);
    try {
      const frag = await api.enrich.fromGithub(login, null);
      setFragment(frag);
      // Default: all suggestions selected. User can toggle off any they don't want.
      setSelected(new Set(frag.suggestions.map(s => s.id)));
      setStep('preview');
    } catch (err: any) {
      setError(err?.message ?? String(err));
      setStep('error');
    }
  }

  function toggle(id: string) {
    setSelected(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  function handleApply() {
    if (!fragment) return;
    onApply(fragment, Array.from(selected));
    onClose();
  }

  const selectedCount = selected.size;
  const totalCount = fragment?.suggestions.length ?? 0;

  return (
    <div className="jh-modal__backdrop" role="dialog" aria-modal>
      <div className="jh-modal jh-modal--enrich">
        {step === 'source' && (
          <form onSubmit={handleFetch}>
            <div className="jh-modal__title">Import from GitHub</div>
            <p className="jh-modal__subtitle">
              JobHunt will pull your top public repositories and draft bullet points
              for each. You'll review every suggestion before anything is merged into
              your resume — and nothing saves to your profile until you hit Save.
            </p>
            <label className="jh-field">
              <span className="jh-field__label">GitHub username</span>
              <input
                ref={firstInputRef}
                className="jh-input"
                value={username}
                onChange={e => setUsername(e.target.value)}
                placeholder="e.g. kris"
                autoComplete="off"
                spellCheck={false}
                required
              />
            </label>
            {error && (
              <div className="jh-banner jh-banner--error" role="alert" style={{ marginTop: 'var(--jh-s-3)' }}>
                <span className="jh-banner__icon"><Icon.Warning /></span>
                <span className="jh-banner__body">{error}</span>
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
            <div className="jh-modal__footer">
              <button type="button" className="jh-btn jh-btn--ghost jh-modal__cancel" onClick={onClose}>
                Cancel
              </button>
              <button type="submit" className="jh-btn jh-btn--primary">
                Fetch repos
              </button>
            </div>
          </form>
        )}

        {step === 'fetching' && (
          <div>
            <div className="jh-modal__title">Importing from GitHub…</div>
            <p className="jh-modal__subtitle">
              Fetching your top repositories and asking Claude to summarize each.
              This usually takes 10–20 seconds.
            </p>
            <div className="jh-enrich-fetching" aria-live="polite">
              <Icon.Spinner size={18} /> Working…
            </div>
          </div>
        )}

        {step === 'error' && (
          <div>
            <div className="jh-modal__title">Import failed</div>
            <p className="jh-modal__subtitle">
              {error ?? 'Something went wrong. You can try again or cancel.'}
            </p>
            <div className="jh-modal__footer">
              <button type="button" className="jh-btn jh-btn--ghost jh-modal__cancel" onClick={onClose}>
                Cancel
              </button>
              <button type="button" className="jh-btn jh-btn--primary" onClick={() => setStep('source')}>
                Try again
              </button>
            </div>
          </div>
        )}

        {step === 'preview' && fragment && (
          <div>
            <div className="jh-modal__title">Review GitHub suggestions</div>
            <p className="jh-modal__subtitle">
              Toggle any you don't want, then click Apply to merge them into your
              editor. Your resume is not saved until you click <strong>Save resume</strong>.
            </p>
            {totalCount === 0 ? (
              <p className="jh-empty__body">
                No public repositories found for this user. Try a different username
                or check that your GitHub profile has public, non-archived repos.
              </p>
            ) : (
              <ul className="jh-enrich-list">
                {fragment.suggestions.map(sug => (
                  <SuggestionRow
                    key={sug.id}
                    suggestion={sug}
                    checked={selected.has(sug.id)}
                    onToggle={() => toggle(sug.id)}
                  />
                ))}
              </ul>
            )}
            <div className="jh-modal__footer">
              <span className="jh-enrich-count">
                {selectedCount} of {totalCount} selected
              </span>
              <button type="button" className="jh-btn jh-btn--ghost" onClick={onClose}>
                Discard
              </button>
              <button
                type="button"
                className="jh-btn jh-btn--primary"
                onClick={handleApply}
                disabled={selectedCount === 0}
              >
                Apply
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function SuggestionRow({
  suggestion, checked, onToggle,
}: { suggestion: EnrichSuggestion; checked: boolean; onToggle: () => void }) {
  return (
    <li className="jh-enrich-row">
      <label className="jh-checkbox">
        <input type="checkbox" checked={checked} onChange={onToggle} />
        <span className="jh-enrich-row__body">
          <span className="jh-enrich-row__markdown">{suggestion.markdown}</span>
          <span className="jh-enrich-row__source">{suggestion.sourceRef}</span>
        </span>
      </label>
    </li>
  );
}
