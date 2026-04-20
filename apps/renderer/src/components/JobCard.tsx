import React from 'react';
import type { Job, PipelineState } from '../types';
import { PipelinePill } from './PipelinePill';

function statusToPill(status: string): { variant: 'neutral' | 'accent' | 'success' | 'warning' | 'error'; label: string } {
  switch (status) {
    case 'queued':    return { variant: 'neutral', label: 'Queued' };
    case 'extracted': return { variant: 'accent',  label: 'Extracted' };
    case 'tailored':  return { variant: 'accent',  label: 'Tailored' };
    case 'rendered':  return { variant: 'success', label: 'Ready' };
    case 'blocked':   return { variant: 'warning', label: 'Blocked' };
    case 'failed':    return { variant: 'error',   label: 'Failed' };
    default:          return { variant: 'neutral', label: status };
  }
}

export function JobCard(props: { job: Job; onOpen: (id: number) => void }) {
  const j = props.job;
  const pill = statusToPill(j.status);
  const extracting = !j.title;
  // Show the pipeline pill alongside the apply-status pill once the job has
  // made it far enough that a hiring-side pipeline matters. Queued /
  // extracted jobs aren't submitted yet — the pipeline hasn't started.
  const showPipelinePill = j.status === 'submitted' && j.pipeline_state;
  const pipelineState = (j.pipeline_state ?? 'applied') as PipelineState;

  return (
    <button
      type="button"
      className="jh-job-card"
      onClick={() => props.onOpen(j.id)}
      aria-label={`Open ${j.title ?? 'untitled job'} at ${j.company ?? 'unknown company'}`}
    >
      <div className="jh-job-card__row">
        {extracting ? (
          <div
            className="jh-skeleton jh-job-card__title-skeleton"
            aria-label="Extracting job title"
          />
        ) : (
          <div className="jh-job-card__title">{j.title}</div>
        )}
        <div className="jh-job-card__pills">
          <span className={`jh-pill jh-pill--${pill.variant}`}>{pill.label}</span>
          {showPipelinePill && <PipelinePill state={pipelineState} />}
        </div>
      </div>
      {extracting && !j.company ? (
        <div className="jh-skeleton jh-job-card__company-skeleton" aria-hidden="true" />
      ) : (
        <p className="jh-job-card__company">{j.company ?? 'Unknown company'}</p>
      )}
      <div className="jh-job-card__url" title={j.url}>{j.url}</div>
    </button>
  );
}
