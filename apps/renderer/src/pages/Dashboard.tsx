import React, { useEffect, useState } from 'react';
import { api } from '../ipc';
import { AddJobForm } from '../components/AddJobForm';
import { JobCard } from '../components/JobCard';
import { Icon } from '../components/Icon';
import type { Job } from '../types';

type ResumeState = 'loading' | 'present' | 'missing';

export function Dashboard(props: {
  onOpenJob: (id: number) => void;
  onGoResume: (e?: React.MouseEvent) => void;
}) {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [resumeState, setResumeState] = useState<ResumeState>('loading');

  const reload = () => {
    api.job.list().then(setJobs).catch(e => console.error('job:list failed', e));
    api.resume.get()
      .then(r => setResumeState(r ? 'present' : 'missing'))
      .catch(e => { console.error('resume:get failed', e); setResumeState('missing'); });
  };

  useEffect(() => { reload(); }, []);

  const resumeMissing = resumeState === 'missing';
  const noJobs = jobs.length === 0;

  return (
    <div className="jh-page">
      <header className="jh-page__header">
        <h1 className="jh-page__title">Applications</h1>
        <p className="jh-page__subtitle">
          Paste a job URL and JobHunt tailors your resume to the posting, then renders an
          ATS-ready PDF. Every call runs on your Claude Max subscription — nothing is sent
          to a third-party server.
        </p>
      </header>

      {resumeMissing && <OnboardingPanel onGoResume={props.onGoResume} />}

      <AddJobForm
        onApplied={jobId => {
          reload();
          props.onOpenJob(jobId);
        }}
        disabled={resumeMissing}
        disabledReason={
          resumeMissing
            ? 'Save your resume first in the Resume tab.'
            : undefined
        }
      />

      {noJobs ? (
        <div className="jh-empty">
          <div className="jh-empty__icon"><Icon.Doc size={36} /></div>
          <p className="jh-empty__title">No applications yet</p>
          <p className="jh-empty__body">
            {resumeMissing
              ? <>
                  Start by <a href="#" className="jh-link" onClick={props.onGoResume}>saving your resume</a>.
                  Then paste a job URL above.
                </>
              : 'Paste a job URL above to create your first tailored resume.'}
          </p>
        </div>
      ) : (
        <div className="jh-job-list">
          {jobs.map(j => (
            <JobCard key={j.id} job={j} onOpen={props.onOpenJob} />
          ))}
        </div>
      )}
    </div>
  );
}

function OnboardingPanel(props: { onGoResume: (e?: React.MouseEvent) => void }) {
  return (
    <div className="jh-onboarding">
      <div className="jh-onboarding__title">Getting started</div>
      <ol className="jh-onboarding__steps">
        <li className="jh-onboarding__step">
          <span className="jh-onboarding__num">1</span>
          <span>
            <a href="#" className="jh-link" onClick={props.onGoResume}>Save your base resume</a>{' '}
            in Markdown plus a list of skills you're comfortable claiming.
          </span>
        </li>
        <li className="jh-onboarding__step">
          <span className="jh-onboarding__num">2</span>
          <span>Paste a job URL below and hit Apply.</span>
        </li>
        <li className="jh-onboarding__step">
          <span className="jh-onboarding__num">3</span>
          <span>
            JobHunt extracts the job description, rewrites your resume to emphasize
            what's relevant (no fabrication), and saves a PDF.
          </span>
        </li>
      </ol>
    </div>
  );
}
