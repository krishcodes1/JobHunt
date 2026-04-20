import React from 'react';
import { Icon } from './Icon';

export type ApplyStage = 'idle' | 'queued' | 'extracting' | 'tailoring' | 'filling' | 'ready' | 'done_partial' | 'failed';

const STAGES: Array<{ key: ApplyStage; label: string }> = [
  { key: 'extracting', label: 'Read the job posting' },
  { key: 'tailoring',  label: 'Tailor your resume' },
  { key: 'filling',    label: 'Fill the application form' },
  { key: 'ready',      label: 'Ready to review' },
];

const STAGE_ORDER: Record<ApplyStage, number> = {
  idle: -1, queued: 0, extracting: 1, tailoring: 2, filling: 3, ready: 4, done_partial: 4, failed: -1,
};

interface Props {
  stage: ApplyStage;
  message: string;
}

export function ApplyProgress({ stage, message }: Props) {
  const currentIdx = STAGE_ORDER[stage] ?? 0;
  const failed = stage === 'failed';

  return (
    <div className="jh-apply-progress" role="status" aria-live="polite">
      <div className="jh-apply-progress__header">
        {failed
          ? <Icon.Warning size={16} />
          : <Icon.Spinner size={16} />}
        <span className="jh-apply-progress__message">{message || 'Working on it…'}</span>
      </div>
      <ol className="jh-apply-progress__steps">
        {STAGES.map((s, i) => {
          const stepIdx = i + 1;
          const done = currentIdx > stepIdx;
          const active = currentIdx === stepIdx;
          const cls = [
            'jh-apply-progress__step',
            done && 'jh-apply-progress__step--done',
            active && 'jh-apply-progress__step--active',
          ].filter(Boolean).join(' ');
          return (
            <li key={s.key} className={cls}>
              <span className="jh-apply-progress__bullet">
                {done ? <Icon.Check size={12} /> : active ? <Icon.Spinner size={12} /> : <Icon.Circle size={12} />}
              </span>
              <span>{s.label}</span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
