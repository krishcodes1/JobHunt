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

  // v10 — the "specific date" input only appears when flexibility === 'specific_date'.
  const showSpecificDate = draft.start_date_flexibility === 'specific_date';
  // Current employer / notice period only matter when the user is currently employed.
  const showEmployerFields = draft.currently_employed === 'yes';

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
    <div className="jh-page jh-page--dense">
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

      <section className="jh-section">
        <div className="jh-section__title">Your info</div>
        <p className="jh-section__hint">
          Required for auto-apply. Appears on every application as your name and contact email.
        </p>
        <div className="jh-field-grid">
          <label className="jh-field">
            <span className="jh-field__label">
              Full name <span className="jh-required" aria-hidden="true">*</span>
            </span>
            <input className="jh-input" placeholder={loading ? 'Loading…' : 'Kris Shroff'} disabled={loading} {...bind('name')} />
          </label>
          <label className="jh-field">
            <span className="jh-field__label">
              Email <span className="jh-required" aria-hidden="true">*</span>
            </span>
            <input className="jh-input" type="email" placeholder={loading ? 'Loading…' : 'you@example.com'} disabled={loading} {...bind('email')} />
          </label>
        </div>
      </section>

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
        <div className="jh-section__title">Availability & start date</div>
        <p className="jh-section__hint">
          Application forms often ask when you can start, whether you're currently working,
          and whether you're free evenings/weekends. Filling these lets JobHunt answer
          date pickers and multi-part availability questions without asking you each time.
        </p>
        <div className="jh-field-grid">
          <label className="jh-field">
            <span className="jh-field__label">When can you start?</span>
            <select className="jh-input" disabled={loading} {...bind('start_date_flexibility')}>
              <option value="">Select…</option>
              <option value="immediate">Immediately</option>
              <option value="two_weeks">In 2 weeks</option>
              <option value="one_month">In 1 month</option>
              <option value="two_months">In 2 months</option>
              <option value="specific_date">On a specific date</option>
            </select>
          </label>
          {showSpecificDate && (
            <label className="jh-field">
              <span className="jh-field__label">Specific start date</span>
              <input
                className="jh-input"
                type="date"
                disabled={loading}
                {...bind('start_date_specific')}
              />
            </label>
          )}
        </div>
        <div className="jh-field-grid">
          <label className="jh-field">
            <span className="jh-field__label">Currently employed?</span>
            <select className="jh-input" disabled={loading} {...bind('currently_employed')}>
              <option value="">Select…</option>
              <option value="yes">Yes</option>
              <option value="no">No</option>
            </select>
          </label>
          {showEmployerFields && (
            <label className="jh-field">
              <span className="jh-field__label">Current employer</span>
              <input
                className="jh-input"
                placeholder="e.g. Acme Corp"
                disabled={loading}
                {...bind('current_employer')}
              />
            </label>
          )}
        </div>
        {showEmployerFields && (
          <div className="jh-field-grid">
            <label className="jh-field">
              <span className="jh-field__label">Notice period</span>
              <input
                className="jh-input"
                placeholder='e.g. "2 weeks" or "30 days"'
                disabled={loading}
                {...bind('notice_period')}
              />
            </label>
          </div>
        )}
        <div className="jh-field-grid">
          <label className="jh-field">
            <span className="jh-field__label">Weekends?</span>
            <select className="jh-input" disabled={loading} {...bind('availability_weekends')}>
              <option value="">Select…</option>
              <option value="yes">Yes</option>
              <option value="no">No</option>
              <option value="flexible">Flexible</option>
            </select>
          </label>
          <label className="jh-field">
            <span className="jh-field__label">Evenings?</span>
            <select className="jh-input" disabled={loading} {...bind('availability_evenings')}>
              <option value="">Select…</option>
              <option value="yes">Yes</option>
              <option value="no">No</option>
              <option value="flexible">Flexible</option>
            </select>
          </label>
        </div>
        <div className="jh-field-grid">
          <label className="jh-field">
            <span className="jh-field__label">Overtime?</span>
            <select className="jh-input" disabled={loading} {...bind('overtime_willing')}>
              <option value="">Select…</option>
              <option value="yes">Yes</option>
              <option value="no">No</option>
              <option value="occasional">Occasional</option>
            </select>
          </label>
          <label className="jh-field">
            <span className="jh-field__label">Travel willingness</span>
            <select className="jh-input" disabled={loading} {...bind('travel_willingness')}>
              <option value="">Select…</option>
              <option value="none">None</option>
              <option value="up_to_25">Up to 25%</option>
              <option value="up_to_50">Up to 50%</option>
              <option value="up_to_75">Up to 75%</option>
              <option value="extensive">Extensive</option>
            </select>
          </label>
        </div>
      </section>

      <section className="jh-section">
        <div className="jh-section__title">Compensation & work mode</div>
        <p className="jh-section__hint">
          Structured salary expectations let JobHunt answer min/max fields, range dropdowns,
          and single "expected salary" inputs automatically. Leave min/max blank to fall
          back to the free-text "Desired salary" field below.
        </p>
        <div className="jh-field-grid">
          <label className="jh-field">
            <span className="jh-field__label">Preferred work mode</span>
            <select className="jh-input" disabled={loading} {...bind('work_mode_preference')}>
              <option value="">Select…</option>
              <option value="remote">Remote</option>
              <option value="hybrid">Hybrid</option>
              <option value="onsite">On-site</option>
              <option value="flexible">Flexible</option>
            </select>
          </label>
          <label className="jh-field">
            <span className="jh-field__label">Salary type</span>
            <select className="jh-input" disabled={loading} {...bind('salary_type')}>
              <option value="">Select…</option>
              <option value="annual">Annual salary</option>
              <option value="hourly">Hourly</option>
              <option value="either">Either</option>
            </select>
          </label>
        </div>
        <div className="jh-field-grid">
          <label className="jh-field">
            <span className="jh-field__label">Salary minimum</span>
            <input
              className="jh-input"
              placeholder="e.g. $80,000 or $35/hr"
              disabled={loading}
              {...bind('salary_min')}
            />
          </label>
          <label className="jh-field">
            <span className="jh-field__label">Salary maximum</span>
            <input
              className="jh-input"
              placeholder="e.g. $110,000 or $50/hr"
              disabled={loading}
              {...bind('salary_max')}
            />
          </label>
        </div>
      </section>

      <section className="jh-section">
        <div className="jh-section__title">Preferences</div>
        <div className="jh-field-grid">
          <label className="jh-field">
            <span className="jh-field__label">Preferred start date (free text)</span>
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
        <div className="jh-section__title">Standard questions</div>
        <p className="jh-section__hint">
          Pre-answered questions that appear on almost every application. JobHunt fills these
          automatically based on your answers here. Leave any blank and the form will flag them
          for you to answer manually.
        </p>
        <div className="jh-field-grid">
          <label className="jh-field">
            <span className="jh-field__label">Are you 18 or older?</span>
            <select className="jh-input" disabled={loading} {...bind('over_18')}>
              <option value="">Select…</option>
              <option value="yes">Yes</option>
              <option value="no">No</option>
            </select>
          </label>
          <label className="jh-field">
            <span className="jh-field__label">Highest level of education</span>
            <select className="jh-input" disabled={loading} {...bind('highest_education')}>
              <option value="">Select…</option>
              <option value="high_school">High school</option>
              <option value="associates">Associate's degree</option>
              <option value="bachelors">Bachelor's degree</option>
              <option value="masters">Master's degree</option>
              <option value="phd">Doctorate / PhD</option>
            </select>
          </label>
        </div>

        <div className="jh-field-grid">
          <label className="jh-field">
            <span className="jh-field__label">Convicted of a felony?</span>
            <select className="jh-input" disabled={loading} {...bind('felony_conviction')}>
              <option value="">Select…</option>
              <option value="no">No</option>
              <option value="yes">Yes</option>
              <option value="decline">Prefer not to answer</option>
            </select>
          </label>
          <label className="jh-field">
            <span className="jh-field__label">Consent to background check?</span>
            <select className="jh-input" disabled={loading} {...bind('background_check_consent')}>
              <option value="">Select…</option>
              <option value="yes">Yes</option>
              <option value="no">No</option>
            </select>
          </label>
        </div>

        <div className="jh-field-grid">
          <label className="jh-field">
            <span className="jh-field__label">Consent to drug test?</span>
            <select className="jh-input" disabled={loading} {...bind('drug_test_consent')}>
              <option value="">Select…</option>
              <option value="yes">Yes</option>
              <option value="no">No</option>
              <option value="decline">Prefer not to answer</option>
            </select>
          </label>
          <label className="jh-field">
            <span className="jh-field__label">Years of experience</span>
            <input className="jh-input" placeholder="e.g. 0, 1-2, 5+" disabled={loading} {...bind('years_experience')} />
          </label>
        </div>

        <div className="jh-field-grid">
          <label className="jh-field">
            <span className="jh-field__label">Desired salary (fallback)</span>
            <input className="jh-input" placeholder='e.g. "$80,000" or "Open to discussion"' disabled={loading} {...bind('desired_salary')} />
          </label>
          <label className="jh-field">
            <span className="jh-field__label">How did you hear about us?</span>
            <input className="jh-input" placeholder="e.g. LinkedIn, Handshake, referral" disabled={loading} {...bind('how_heard')} />
          </label>
        </div>

        <div className="jh-field-grid">
          <label className="jh-field">
            <span className="jh-field__label">Valid driver's license?</span>
            <select className="jh-input" disabled={loading} {...bind('has_drivers_license')}>
              <option value="">Select…</option>
              <option value="yes">Yes</option>
              <option value="no">No</option>
            </select>
          </label>
          <label className="jh-field">
            <span className="jh-field__label">Languages spoken</span>
            <input
              className="jh-input"
              placeholder="e.g. English (native), Spanish (conversational)"
              disabled={loading}
              {...bind('languages_spoken')}
            />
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
