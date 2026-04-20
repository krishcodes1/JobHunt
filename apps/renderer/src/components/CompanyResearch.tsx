import React, { useEffect, useState } from 'react';
import { api } from '../ipc';
import type {
  CachedPayload,
  CompanyResearch as CompanyResearchData,
  NewsSignal,
  SalarySignal,
  TechSignal,
} from '../ipc';
import { Icon } from './Icon';

type LoadState = 'loading' | 'ready' | 'error';

/**
 * The "About this company" card. Non-blocking — fires `research:forCompany`
 * on mount and renders each subcard independently. Failures in any one
 * signal never affect the others.
 */
export function CompanyResearch({ companyName }: { companyName: string | null | undefined }) {
  const [data, setData] = useState<CompanyResearchData | null>(null);
  const [state, setState] = useState<LoadState>('loading');
  const [refreshing, setRefreshing] = useState(false);

  const run = React.useCallback((bypassCache: boolean) => {
    if (!companyName) { setState('ready'); setData(null); return; }
    if (bypassCache) setRefreshing(true); else setState('loading');
    api.research
      .forCompany(companyName, bypassCache)
      .then((res) => { setData(res); setState('ready'); })
      .catch(() => { setState('error'); })
      .finally(() => setRefreshing(false));
  }, [companyName]);

  useEffect(() => { run(false); }, [run]);

  if (!companyName) return null;

  return (
    <section className="jh-section jh-research" aria-label="About this company">
      <div className="jh-research__header">
        <div>
          <div className="jh-section__title">About this company</div>
          <div className="jh-research__headline">{companyName}</div>
        </div>
        <button
          type="button"
          className="jh-research__refresh"
          onClick={() => run(true)}
          disabled={refreshing || state === 'loading'}
          aria-label="Refresh company research"
          title="Refresh"
        >
          <Icon.Spinner size={14} className={refreshing ? '' : 'jh-hidden-spin'} />
          <span style={{ marginLeft: 6 }}>Refresh</span>
        </button>
      </div>

      <div className="jh-research__grid">
        <SalaryCard state={state} payload={data?.salary ?? null} companyName={companyName} />
        <TechCard   state={state} payload={data?.tech   ?? null} companyName={companyName} />
        <NewsCard   state={state} payload={data?.news   ?? null} companyName={companyName} />
      </div>
    </section>
  );
}

function Shell(props: {
  icon: React.ReactNode;
  title: string;
  children: React.ReactNode;
  sourceLabel?: string;
  sourceUrl?: string;
}) {
  return (
    <div className="jh-research-card">
      <div className="jh-research-card__head">
        <span className="jh-research-card__icon" aria-hidden>{props.icon}</span>
        <span className="jh-research-card__title">{props.title}</span>
      </div>
      <div className="jh-research-card__body">{props.children}</div>
      {props.sourceUrl && (
        <div className="jh-research-card__source">
          Source:&nbsp;
          <a href={props.sourceUrl} onClick={(e) => e.preventDefault()} title={props.sourceUrl}>
            {props.sourceLabel ?? props.sourceUrl}
          </a>
        </div>
      )}
    </div>
  );
}

function Loading({ label }: { label: string }) {
  return (
    <>
      <div className="jh-skeleton" style={{ height: 18, width: '55%', marginBottom: 6 }} />
      <div className="jh-skeleton" style={{ height: 14, width: '80%' }} />
      <span className="jh-sr-only">Loading {label}…</span>
    </>
  );
}

function Empty({ message }: { message: string }) {
  return <div className="jh-research-card__empty">{message}</div>;
}

function SalaryCard(props: {
  state: LoadState;
  payload: CachedPayload<SalarySignal> | null;
  companyName: string;
}) {
  const icon = <DollarIcon />;
  if (props.state === 'loading') {
    return <Shell icon={icon} title="Salary"><Loading label="salary" /></Shell>;
  }
  if (props.state === 'error' || !props.payload) {
    return (
      <Shell icon={icon} title="Salary">
        <Empty message={`No salary data available for ${props.companyName}.`} />
      </Shell>
    );
  }
  if (props.payload.ok === false) {
    return (
      <Shell icon={icon} title="Salary">
        <Empty message={props.payload.error} />
      </Shell>
    );
  }
  const d = props.payload.data;
  return (
    <Shell
      icon={icon}
      title="Salary"
      sourceLabel="Levels.fyi"
      sourceUrl={d.sourceUrl}
    >
      <div className="jh-research-card__headline">{d.summary}</div>
      <div className="jh-research-card__detail">Similar roles at {props.companyName}</div>
    </Shell>
  );
}

function TechCard(props: {
  state: LoadState;
  payload: CachedPayload<TechSignal> | null;
  companyName: string;
}) {
  const icon = <CodeIcon />;
  if (props.state === 'loading') {
    return <Shell icon={icon} title="Tech"><Loading label="tech stack" /></Shell>;
  }
  if (props.state === 'error' || !props.payload) {
    return (
      <Shell icon={icon} title="Tech">
        <Empty message={`No public GitHub organization found for ${props.companyName}.`} />
      </Shell>
    );
  }
  if (props.payload.ok === false) {
    return (
      <Shell icon={icon} title="Tech">
        <Empty message={props.payload.error} />
      </Shell>
    );
  }
  const d = props.payload.data;
  const langLine = d.languages.length > 0 ? d.languages.slice(0, 3).join(', ') : 'No primary language detected';
  const fwLine =
    d.frameworks.length > 0
      ? `${d.frameworks.slice(0, 3).join(', ')} seen in top repos`
      : 'Based on public GitHub activity';
  return (
    <Shell icon={icon} title="Tech" sourceLabel="GitHub" sourceUrl={d.sourceUrl}>
      <div className="jh-research-card__headline">{langLine}</div>
      <div className="jh-research-card__detail">{fwLine}</div>
    </Shell>
  );
}

function NewsCard(props: {
  state: LoadState;
  payload: CachedPayload<NewsSignal> | null;
  companyName: string;
}) {
  const icon = <NewsIcon />;
  if (props.state === 'loading') {
    return <Shell icon={icon} title="News"><Loading label="news" /></Shell>;
  }
  if (props.state === 'error' || !props.payload) {
    return (
      <Shell icon={icon} title="News">
        <Empty message={`No Hacker News threads about ${props.companyName} in the last 90 days.`} />
      </Shell>
    );
  }
  if (props.payload.ok === false) {
    return (
      <Shell icon={icon} title="News">
        <Empty message={props.payload.error} />
      </Shell>
    );
  }
  const d = props.payload.data;
  const top = d.items[0];
  return (
    <Shell icon={icon} title="News" sourceLabel="Hacker News" sourceUrl={d.sourceUrl}>
      <div className="jh-research-card__headline">
        {d.items.length} thread{d.items.length === 1 ? '' : 's'} in last 90 days
      </div>
      {top && (
        <div className="jh-research-card__detail" title={top.title}>
          Most recent:&nbsp;
          <a href={top.url} onClick={(e) => e.preventDefault()}>"{truncate(top.title, 60)}"</a>
          &nbsp;· {top.points} pts
        </div>
      )}
    </Shell>
  );
}

function truncate(s: string, n: number): string {
  if (!s) return '';
  if (s.length <= n) return s;
  return s.slice(0, n - 1).trimEnd() + '…';
}

/* -------------------------- tiny SVGs (local to this component) -------- */

function DollarIcon() {
  return (
    <svg width={16} height={16} viewBox="0 0 24 24" fill="none"
         stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <line x1="12" y1="1" x2="12" y2="23" />
      <path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6" />
    </svg>
  );
}
function CodeIcon() {
  return (
    <svg width={16} height={16} viewBox="0 0 24 24" fill="none"
         stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <polyline points="16 18 22 12 16 6" />
      <polyline points="8 6 2 12 8 18" />
    </svg>
  );
}
function NewsIcon() {
  return (
    <svg width={16} height={16} viewBox="0 0 24 24" fill="none"
         stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M4 5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v14a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2" />
      <line x1="8"  y1="7"  x2="14" y2="7" />
      <line x1="8"  y1="11" x2="14" y2="11" />
      <line x1="8"  y1="15" x2="14" y2="15" />
    </svg>
  );
}
