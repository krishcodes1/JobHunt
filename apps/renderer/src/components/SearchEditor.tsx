import React, { useEffect, useState } from 'react';
import type { Ats, Search, SearchFilters, TargetCompany } from '../ipc';
import { Icon } from './Icon';

export interface SearchEditorValue {
  name: string;
  filters: SearchFilters;
}

const MAX_COMPANIES = 20;

const DEFAULT_FILTERS: SearchFilters = {
  include_keywords: [],
  exclude_keywords: [],
  location_regex: '',
  remote_ok: false,
  companies: [],
  posted_within_days: null,
};

function parseCsv(s: string): string[] {
  return s.split(',').map(x => x.trim()).filter(Boolean);
}

function fromInitial(initial: Search | null): SearchEditorValue {
  if (!initial) {
    return { name: '', filters: { ...DEFAULT_FILTERS } };
  }
  return { name: initial.name, filters: { ...initial.filters } };
}

export function SearchEditor(props: {
  initial: Search | null;
  onCancel: () => void;
  onSave: (value: SearchEditorValue) => Promise<void> | void;
  busy?: boolean;
}) {
  const [state, setState] = useState<SearchEditorValue>(() => fromInitial(props.initial));
  const [includeCsv, setIncludeCsv] = useState<string>(state.filters.include_keywords.join(', '));
  const [excludeCsv, setExcludeCsv] = useState<string>(state.filters.exclude_keywords.join(', '));
  const [newAts, setNewAts] = useState<Ats>('greenhouse');
  const [newSlug, setNewSlug] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const next = fromInitial(props.initial);
    setState(next);
    setIncludeCsv(next.filters.include_keywords.join(', '));
    setExcludeCsv(next.filters.exclude_keywords.join(', '));
    setNewAts('greenhouse');
    setNewSlug('');
    setError(null);
  }, [props.initial]);

  const setFilters = (patch: Partial<SearchFilters>) =>
    setState(s => ({ ...s, filters: { ...s.filters, ...patch } }));

  const addCompany = () => {
    const slug = newSlug.trim();
    if (!slug) { setError('Slug cannot be empty'); return; }
    if (state.filters.companies.length >= MAX_COMPANIES) {
      setError(`At most ${MAX_COMPANIES} companies per search.`);
      return;
    }
    const next: TargetCompany = { ats: newAts, slug };
    setFilters({ companies: [...state.filters.companies, next] });
    setNewSlug('');
    setError(null);
  };

  const removeCompany = (idx: number) => {
    setFilters({ companies: state.filters.companies.filter((_, i) => i !== idx) });
  };

  const save = async () => {
    setError(null);
    const name = state.name.trim();
    if (!name) { setError('Name is required'); return; }
    // Validate regex if provided.
    if (state.filters.location_regex) {
      try { new RegExp(state.filters.location_regex); }
      catch { setError('Location filter is not a valid regex'); return; }
    }
    const filters: SearchFilters = {
      ...state.filters,
      include_keywords: parseCsv(includeCsv),
      exclude_keywords: parseCsv(excludeCsv),
    };
    await props.onSave({ name, filters });
  };

  return (
    <div className="jh-search-editor" role="dialog" aria-label={props.initial ? 'Edit search' : 'New search'}>
      <div className="jh-search-editor__row">
        <label className="jh-field">
          <span className="jh-field__label">Name<span className="jh-required">*</span></span>
          <input
            className="jh-input"
            value={state.name}
            onChange={e => setState(s => ({ ...s, name: e.target.value }))}
            placeholder="NYC SWE internships"
            autoFocus
          />
        </label>
      </div>

      <div className="jh-field-grid">
        <label className="jh-field">
          <span className="jh-field__label">Include keywords</span>
          <input
            className="jh-input"
            value={includeCsv}
            onChange={e => setIncludeCsv(e.target.value)}
            placeholder="engineer, developer, swe"
          />
          <span className="jh-field__hint">Comma-separated. At least one must appear in the job title.</span>
        </label>
        <label className="jh-field">
          <span className="jh-field__label">Exclude keywords</span>
          <input
            className="jh-input"
            value={excludeCsv}
            onChange={e => setExcludeCsv(e.target.value)}
            placeholder="senior, staff, principal"
          />
          <span className="jh-field__hint">Any match disqualifies the posting.</span>
        </label>
      </div>

      <div className="jh-field-grid">
        <label className="jh-field">
          <span className="jh-field__label">Location filter (regex)</span>
          <input
            className="jh-input"
            value={state.filters.location_regex}
            onChange={e => setFilters({ location_regex: e.target.value })}
            placeholder="New York|NYC|Remote"
          />
          <span className="jh-field__hint">Empty = any location.</span>
        </label>
        <label className="jh-field">
          <span className="jh-field__label">Posted within</span>
          <select
            className="jh-input"
            value={state.filters.posted_within_days == null ? 'any' : String(state.filters.posted_within_days)}
            onChange={e => setFilters({ posted_within_days: e.target.value === 'any' ? null : Number(e.target.value) })}
          >
            <option value="any">Any</option>
            <option value="7">Last 7 days</option>
            <option value="30">Last 30 days</option>
            <option value="90">Last 90 days</option>
          </select>
        </label>
      </div>

      <label className="jh-checkbox">
        <input
          type="checkbox"
          checked={state.filters.remote_ok}
          onChange={e => setFilters({ remote_ok: e.target.checked })}
        />
        Remote OK — postings whose location contains "Remote" pass regardless of the regex.
      </label>

      <div className="jh-field" style={{ marginTop: 16 }}>
        <span className="jh-field__label">
          Target companies ({state.filters.companies.length}/{MAX_COMPANIES})
        </span>
        {state.filters.companies.length > 0 && (
          <ul className="jh-company-list" aria-label="Target companies">
            {state.filters.companies.map((c, i) => (
              <li key={`${c.ats}-${c.slug}-${i}`} className="jh-company-list__item">
                <span className="jh-chip">
                  <span className="jh-chip__ats">{c.ats}</span>
                  <span className="jh-chip__slug">{c.slug}</span>
                </span>
                <button
                  type="button"
                  className="jh-btn jh-btn--icon"
                  aria-label={`Remove ${c.ats}/${c.slug}`}
                  onClick={() => removeCompany(i)}
                >
                  <Icon.Close size={14} />
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="jh-company-add">
          <select
            className="jh-input jh-company-add__ats"
            value={newAts}
            onChange={e => setNewAts(e.target.value as Ats)}
            aria-label="ATS provider"
          >
            <option value="greenhouse">Greenhouse</option>
            <option value="lever">Lever</option>
            <option value="ashby">Ashby (v1.5)</option>
          </select>
          <input
            className="jh-input jh-company-add__slug"
            value={newSlug}
            onChange={e => setNewSlug(e.target.value)}
            placeholder="company slug (e.g. stripe)"
            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addCompany(); } }}
          />
          <button type="button" className="jh-btn jh-btn--ghost jh-btn--sm" onClick={addCompany}>Add</button>
        </div>
        <span className="jh-field__hint">
          Slug is the last path segment in the company's ATS board URL.
          <br />
          Greenhouse: <code>boards.greenhouse.io/&lt;slug&gt;</code>. Lever: <code>jobs.lever.co/&lt;slug&gt;</code>.
        </span>
      </div>

      {error && (
        <div className="jh-form-error" role="alert" style={{ marginTop: 12 }}>
          <span className="jh-banner__body">{error}</span>
        </div>
      )}

      <div className="jh-search-editor__footer">
        <button type="button" className="jh-btn jh-btn--ghost" onClick={props.onCancel} disabled={props.busy}>
          Cancel
        </button>
        <button type="button" className="jh-btn jh-btn--primary" onClick={save} disabled={props.busy}>
          {props.busy ? 'Saving…' : props.initial ? 'Save changes' : 'Create search'}
        </button>
      </div>
    </div>
  );
}
