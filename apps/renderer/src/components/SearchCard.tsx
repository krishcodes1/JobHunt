import React from 'react';
import type { SearchWithCounts } from '../ipc';
import { Icon } from './Icon';

function formatRelative(ts: number | null): string {
  if (ts == null) return 'Never run';
  const now = Math.floor(Date.now() / 1000);
  const diff = now - ts;
  if (diff < 60) return `${diff}s ago`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86_400) return `${Math.floor(diff / 3600)}h ago`;
  const d = new Date(ts * 1000);
  return d.toLocaleDateString();
}

export function SearchCard(props: {
  search: SearchWithCounts;
  running: boolean;
  onRun: (id: number) => void;
  onEdit: (id: number) => void;
  onDelete: (id: number) => void;
}) {
  const { search, running } = props;
  const newPill = search.new_since_last_run > 0;
  return (
    <div className="jh-search-card" aria-labelledby={`search-${search.id}-name`}>
      <div className="jh-search-card__header">
        <div className="jh-search-card__title-row">
          <h3 id={`search-${search.id}-name`} className="jh-search-card__name">{search.name}</h3>
          {newPill && (
            <span className="jh-pill jh-pill--accent" title={`${search.new_since_last_run} new since last run`}>
              {search.new_since_last_run} new
            </span>
          )}
        </div>
        <div className="jh-search-card__meta">
          <span>{search.filters.companies.length} {search.filters.companies.length === 1 ? 'company' : 'companies'}</span>
          <span aria-hidden="true">·</span>
          <span>{search.match_count} total {search.match_count === 1 ? 'match' : 'matches'}</span>
          <span aria-hidden="true">·</span>
          <span>{formatRelative(search.last_run_at)}</span>
        </div>
      </div>

      {search.filters.companies.length > 0 && (
        <div className="jh-search-card__chips">
          {search.filters.companies.slice(0, 6).map((c, i) => (
            <span key={`${c.ats}-${c.slug}-${i}`} className="jh-chip">
              <span className="jh-chip__ats">{c.ats}</span>
              <span className="jh-chip__slug">{c.slug}</span>
            </span>
          ))}
          {search.filters.companies.length > 6 && (
            <span className="jh-chip jh-chip--muted">+{search.filters.companies.length - 6}</span>
          )}
        </div>
      )}

      <div className="jh-search-card__actions">
        <button
          type="button"
          className="jh-btn jh-btn--primary jh-btn--sm"
          onClick={() => props.onRun(search.id)}
          disabled={running || search.filters.companies.length === 0}
          title={search.filters.companies.length === 0 ? 'Add at least one company first' : undefined}
        >
          {running ? (
            <>
              <Icon.Spinner size={14} />
              Running…
            </>
          ) : (
            'Run now'
          )}
        </button>
        <button type="button" className="jh-btn jh-btn--ghost jh-btn--sm" onClick={() => props.onEdit(search.id)}>
          Edit
        </button>
        <button
          type="button"
          className="jh-btn jh-btn--ghost jh-btn--sm"
          onClick={() => props.onDelete(search.id)}
        >
          Delete
        </button>
      </div>
    </div>
  );
}
