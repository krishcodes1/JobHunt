import React, { useEffect, useState } from 'react';
import { api } from '../ipc';
import { Icon } from '../components/Icon';
import { ReviewPanel } from '../components/ReviewPanel';

type LoadState = 'loading' | 'ready' | 'empty' | 'error';

export function JobDetail(props: { jobId: number; onBack: () => void }) {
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
          <span>Failed to load application: {err}</span>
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

  return (
    <div className="jh-page">
      {back}

      <header className="jh-job-header">
        <h1 className="jh-job-header__title">{job?.title ?? 'Untitled job'}</h1>
        <div className="jh-job-header__meta">
          <span>{job?.company ?? 'Unknown company'}</span>
          {job?.url && (
            <>
              <span aria-hidden="true">·</span>
              <a href={job.url} title={job.url} onClick={e => e.preventDefault()}>
                {job.url}
              </a>
            </>
          )}
        </div>
      </header>

      {flags.length > 0 && (
        <div className="jh-banner jh-banner--warning" role="alert">
          <span className="jh-banner__icon"><Icon.Warning /></span>
          <span>
            Fabrication guard flagged {flags.length === 1 ? 'an unfamiliar entity' : `${flags.length} unfamiliar entities`}{' '}
            in the tailored resume: <strong>{flags.join(', ')}</strong>. Review before
            sending — these don't appear in your base resume or skills list.
          </span>
        </div>
      )}

      <div className="jh-row" style={{ marginBottom: 'var(--jh-s-6)' }}>
        <button
          className="jh-btn jh-btn--primary"
          onClick={() => api.application.openPdf(data.tailored_pdf_path)}
        >
          <Icon.ExternalLink /> Open PDF
        </button>
      </div>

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
