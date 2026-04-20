import React, { useEffect, useState } from 'react';
import { api, UserProfile } from '../ipc';
import { Icon } from '../components/Icon';

type ProfileDraft = Partial<UserProfile>;

export function Profile() {
  const [draft, setDraft] = useState<ProfileDraft>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.profile.get()
      .then(p => { setDraft(p ?? {}); setLoading(false); })
      .catch(e => { console.error('profile:get failed', e); setError(e?.message ?? String(e)); setLoading(false); });
  }, []);

  function bind<K extends keyof UserProfile>(key: K) {
    return {
      value: (draft[key] ?? '') as string,
      onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
        setDraft(d => ({ ...d, [key]: e.target.value })),
    };
  }

  async function save() {
    try {
      setError(null);
      setSaving(true);
      const patch: Record<string, string> = {};
      for (const [k, v] of Object.entries(draft)) {
        if (typeof v === 'string') patch[k] = v;
      }
      const res = await api.profile.save(patch);
      if (res) setDraft(res);
      setSaved(true);
      setTimeout(() => setSaved(false), 1800);
    } catch (e: any) {
      console.error('profile:save failed', e);
      setError(e?.message ?? String(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="jh-page">
      <header className="jh-page__header">
        <h1 className="jh-page__title">Your profile</h1>
        <p className="jh-page__subtitle">
          JobHunt fills these values into every application form automatically.
          Demographic questions (race, gender, veteran status, disability) always
          default to "Decline to self-identify" and aren't stored here.
        </p>
      </header>

      {error && (
        <div className="jh-banner jh-banner--error" role="alert">
          <span className="jh-banner__icon"><Icon.Warning /></span>
          <span>{error}</span>
        </div>
      )}

      <section className="jh-section">
        <div className="jh-section__title">Contact</div>
        <p className="jh-section__hint">Used on every application.</p>
        <div className="jh-field-grid">
          <label className="jh-field">
            <span className="jh-field__label">Phone</span>
            <input className="jh-input" type="tel" placeholder="347-555-0100" disabled={loading} {...bind('phone')} />
          </label>
          <label className="jh-field">
            <span className="jh-field__label">Location</span>
            <input className="jh-input" placeholder="New York, NY" disabled={loading} {...bind('location')} />
          </label>
        </div>
      </section>

      <section className="jh-section">
        <div className="jh-section__title">Online presence</div>
        <p className="jh-section__hint">Full URLs (including <code>https://</code>).</p>
        <label className="jh-field">
          <span className="jh-field__label">LinkedIn</span>
          <input className="jh-input" placeholder="https://linkedin.com/in/your-handle" disabled={loading} {...bind('linkedin_url')} />
        </label>
        <label className="jh-field">
          <span className="jh-field__label">GitHub</span>
          <input className="jh-input" placeholder="https://github.com/your-handle" disabled={loading} {...bind('github_url')} />
        </label>
        <label className="jh-field">
          <span className="jh-field__label">Portfolio / personal site</span>
          <input className="jh-input" placeholder="https://you.example.com" disabled={loading} {...bind('portfolio_url')} />
        </label>
      </section>

      <section className="jh-section">
        <div className="jh-section__title">Work authorization</div>
        <p className="jh-section__hint">
          Many applications ask this. JobHunt never guesses — if these are blank
          the form will flag them for you to answer manually.
        </p>
        <div className="jh-field-grid">
          <label className="jh-field">
            <span className="jh-field__label">Status</span>
            <select className="jh-input" disabled={loading} {...bind('work_auth_status')}>
              <option value="">Select…</option>
              <option value="citizen">US citizen</option>
              <option value="permanent_resident">Permanent resident</option>
              <option value="visa">Visa holder (H-1B, O-1, etc.)</option>
              <option value="international_student">International student (F-1 / OPT)</option>
              <option value="other">Other</option>
            </select>
          </label>
          <label className="jh-field">
            <span className="jh-field__label">Need sponsorship?</span>
            <select className="jh-input" disabled={loading} {...bind('needs_sponsorship')}>
              <option value="">Select…</option>
              <option value="no">No</option>
              <option value="yes">Yes, now or in the future</option>
            </select>
          </label>
        </div>
      </section>

      <section className="jh-section">
        <div className="jh-section__title">Preferences</div>
        <div className="jh-field-grid">
          <label className="jh-field">
            <span className="jh-field__label">Preferred start date</span>
            <input className="jh-input" placeholder="e.g. May 2026, or Immediately" disabled={loading} {...bind('preferred_start')} />
          </label>
          <label className="jh-field">
            <span className="jh-field__label">Willing to relocate?</span>
            <select className="jh-input" disabled={loading} {...bind('willing_to_relocate')}>
              <option value="">Select…</option>
              <option value="yes">Yes</option>
              <option value="no">No</option>
              <option value="remote_only">Remote only</option>
            </select>
          </label>
        </div>
      </section>

      <section className="jh-section">
        <div className="jh-section__title">Identity</div>
        <label className="jh-field">
          <span className="jh-field__label">Pronouns</span>
          <input className="jh-input" placeholder="e.g. he/him, she/her, they/them" disabled={loading} {...bind('pronouns')} />
        </label>
      </section>

      <div className="jh-save-row">
        <button className="jh-btn jh-btn--primary" onClick={save} disabled={loading || saving}>
          {saving ? 'Saving…' : 'Save profile'}
        </button>
        {saved && (
          <span className="jh-saved-indicator">
            <Icon.Check /> Saved
          </span>
        )}
      </div>
    </div>
  );
}
