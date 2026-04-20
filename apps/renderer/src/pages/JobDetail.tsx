import React, { useEffect, useState } from 'react';
import { api } from '../ipc';
import { Icon } from '../components/Icon';
import { ReviewPanel } from '../components/ReviewPanel';
import { PipelineEditor } from '../components/PipelineEditor';
import { CompanyResearch } from '../components/CompanyResearch';
import type { PipelineState } from '../types';

type LoadState = 'loading' | 'ready' | 'empty' | 'error';

export function JobDetail(props: {
  jobId: number;
  onBack: () => void;
  onOpenPrep?: (jobId: number) => void;
}) {
  const [data, setData] = useState<any>(null);
  const [state, setState] = useState<LoadState>('loading');
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    setState('loading'); setErr(null);
    api.application.getByJob(props.jobId)
      .then(a => { setData(a); setState(a ? 'ready' : 'empty'); })
      .catch(e => { setErr(e?.message ?? String(e)); setState('error'); });
  }, [props.jobId]);

  const back = (
    <button className="jh-back" onClick={props.onBack}>
      <Icon.ArrowLeft /> Back to applications
    </button>
  );

  if (state === 'loading') {
    return (
      <div className="jh-page">
        {back}
        <JobDetailSkeleton />
      </div>
    );
  }

  if (state === 'error') {
    return (
      <div className="jh-page">
        {back}
        <div className="jh-banner jh-banner--error" role="alert">
          <span className="jh-banner__icon"><Icon.Warning /></span>
          <span className="jh-banner__body">Failed to load application: {err}</span>
          <button
            type="button"
            className="jh-banner__dismiss"
            aria-label="Dismiss error"
            onClick={() => setErr(null)}
          >
            <Icon.Close size={14} />
          </button>
        </div>
      </div>
    );
  }

  if (state === 'empty' || !data) {
    return (
      <div className="jh-page">
        {back}
        <div className="jh-empty">
          <p className="jh-empty__title">No application yet</p>
          <p className="jh-empty__body">
            This job hasn't been fully processed. It may still be tailoring, or an
            earlier run was interrupted.
          </p>
        </div>
      </div>
    );
  }

  const job = data.job;
  const flags: string[] = data.fabrication_flags ?? [];
  const submitted = data.submitted_at !== null && data.submitted_at !== undefined;
  const submittedVerdict = (() => {
    if (!submitted || !data.outcome) return null;
    try {
      const o = JSON.parse(data.outcome);
      if (o && typeof o.status === 'string') return o as { status: string; evidence?: string };
    } catch { /* legacy plain-text outcome */ }
    return null;
  })();

  return (
    <div className="jh-page">
      {back}

      <header className="jh-job-header">
        <h1 className="jh-job-header__title">{job?.title ?? 'Untitled job'}</h1>
        <div className="jh-job-header__meta">
          <span>{job?.company ?? 'Unknown company'}</span>
          {submittedVerdict && (
            <>
              <span aria-hidden="true">·</span>
              <span
                className={
                  'jh-pill ' +
                  (submittedVerdict.status === 'success'  ? 'jh-pill--success' :
                   submittedVerdict.status === 'failure'  ? 'jh-pill--error'   :
                                                            'jh-pill--warning')
                }
                title={submittedVerdict.evidence ?? ''}
              >
                {submittedVerdict.status === 'success'  ? 'Submitted' :
                 submittedVerdict.status === 'failure'  ? 'Submit failed'  :
                                                          'Submitted (uncertain)'}
              </span>
            </>
          )}
          {job?.url && (
            <>
              <span aria-hidden="true">·</span>
              <a href={job.url} title={job.url} onClick={e => e.preventDefault()} className="jh-job-header__url">
                <span>{job.url}</span>
                <Icon.ArrowUpRight size={12} />
              </a>
            </>
          )}
        </div>
      </header>

      {flags.length > 0 && (
        <div className="jh-banner jh-banner--warning" role="alert">
          <span className="jh-banner__icon"><Icon.Warning /></span>
          <span className="jh-banner__body">
            Fabrication guard flagged {flags.length === 1 ? 'an unfamiliar entity' : `${flags.length} unfamiliar entities`}{' '}
            in the tailored resume: <strong>{flags.join(', ')}</strong>. Review before
            sending — these don't appear in your base resume or skills list.
          </span>
        </div>
      )}

      {job && (
        <PipelineEditor
          jobId={job.id}
          initialState={(job.pipeline_state ?? 'applied') as PipelineState}
          initialNotes={job.pipeline_notes ?? ''}
          initialUpdatedAt={job.pipeline_updated_at ?? null}
          onSaved={(next) => {
            // Keep the `data` snapshot in sync so the header/pill stays fresh
            // without a full refetch round-trip.
            setData((d: any) => d ? {
              ...d,
              job: {
                ...d.job,
                pipeline_state: next.state,
                pipeline_notes: next.notes,
                pipeline_updated_at: next.updated_at,
              },
            } : d);
          }}
        />
      )}

      <div className="jh-row" style={{ marginBottom: 'var(--jh-s-6)' }}>
        <button
          className="jh-btn jh-btn--primary"
          onClick={() => api.application.openPdf(data.tailored_pdf_path)}
        >
          <Icon.ExternalLink /> Open PDF
        </button>
        {props.onOpenPrep && (
          <button
            className="jh-btn jh-btn--ghost"
            onClick={() => props.onOpenPrep!(props.jobId)}
            aria-label="Open the interview prep page for this job"
          >
            <Icon.Doc size={14} /> Prep for interview
          </button>
        )}
      </div>

      <CompanyResearch companyName={job?.company ?? null} />

      <section className="jh-section">
        <div className="jh-section__title">Tailored resume</div>
        <p className="jh-section__hint">
          Markdown source of the resume that was rendered to the PDF above. Review it
          before you submit anywhere — especially any flagged entities.
        </p>
        <pre className="jh-tailored-md">{data.tailored_md}</pre>
      </section>

      {data.screenshot_path && (
        <ReviewPanel
          application={data}
          onSubmitted={() => {
            // reload to refresh submitted_at / outcome
            setState('loading');
            api.application.getByJob(props.jobId)
              .then(a => { setData(a); setState(a ? 'ready' : 'empty'); })
              .catch(e => { setErr(e?.message ?? String(e)); setState('error'); });
          }}
        />
      )}
    </div>
  );
}

function JobDetailSkeleton() {
  return (
    <>
      <div className="jh-skeleton" style={{ height: 32, width: '60%', marginBottom: 10 }} />
      <div className="jh-skeleton" style={{ height: 18, width: '35%', marginBottom: 32 }} />
      <div className="jh-skeleton" style={{ height: 40, width: 140, marginBottom: 24 }} />
      <div className="jh-skeleton" style={{ height: 320 }} />
    </>
  );
}
