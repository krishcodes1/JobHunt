import React from 'react';
import type { PrepQuestion, PrepTalkingPoint, PrepFlashcard } from '../ipc';

/**
 * Lightweight card primitives for each section of an interview-prep pack.
 *
 * Kept as a family of sub-components (PrepCard.Question, PrepCard.Talking,
 * PrepCard.Flashcard, PrepCard.Ask) rather than a single polymorphic one —
 * each section has a distinct visual treatment and keeping them as siblings
 * makes the rendering code in InterviewPrep.tsx read top-to-bottom.
 */
export const PrepCard = {
  Question(props: { index: number; q: PrepQuestion }) {
    const { index, q } = props;
    const pillClass =
      q.category === 'technical' ? 'jh-pill jh-pill--accent' : 'jh-pill jh-pill--neutral';
    return (
      <article className="jh-prep-card jh-prep-card--question">
        <header className="jh-prep-card__head">
          <span className="jh-prep-card__num">Q{index + 1}</span>
          <span className={pillClass}>{q.category}</span>
        </header>
        <p className="jh-prep-card__question">{q.question}</p>
        <p className="jh-prep-card__why">
          <strong>Why this is likely: </strong>
          {q.why_relevant}
        </p>
      </article>
    );
  },

  Talking(props: {
    index: number;
    point: PrepTalkingPoint;
    questionsCount: number;
    flagged?: boolean;
  }) {
    const { index, point, questionsCount, flagged } = props;
    return (
      <article
        className={
          'jh-prep-card jh-prep-card--talking' + (flagged ? ' jh-prep-card--flagged' : '')
        }
      >
        <header className="jh-prep-card__head">
          <span className="jh-prep-card__num">T{index + 1}</span>
          {flagged && <span className="jh-pill jh-pill--warning">review</span>}
          {point.question_ids.length > 0 && (
            <span className="jh-prep-card__maps">
              Maps to{' '}
              {point.question_ids
                .filter(id => id >= 1 && id <= questionsCount)
                .map(id => `Q${id}`)
                .join(', ') || '—'}
            </span>
          )}
        </header>
        <p className="jh-prep-card__topic">{point.topic}</p>
        <blockquote className="jh-prep-card__evidence">
          &ldquo;{point.evidence_from_resume}&rdquo;
        </blockquote>
      </article>
    );
  },

  Flashcard(props: { index: number; card: PrepFlashcard; flagged?: boolean }) {
    const { index, card, flagged } = props;
    return (
      <article
        className={
          'jh-prep-card jh-prep-card--flash' + (flagged ? ' jh-prep-card--flagged' : '')
        }
      >
        <header className="jh-prep-card__head">
          <span className="jh-prep-card__num">F{index + 1}</span>
          {flagged && <span className="jh-pill jh-pill--warning">review</span>}
        </header>
        <p className="jh-prep-card__concept">{card.concept}</p>
        <p className="jh-prep-card__note">{card.note}</p>
      </article>
    );
  },

  Ask(props: { index: number; text: string }) {
    const { index, text } = props;
    return (
      <article className="jh-prep-card jh-prep-card--ask">
        <header className="jh-prep-card__head">
          <span className="jh-prep-card__num">A{index + 1}</span>
        </header>
        <p className="jh-prep-card__ask">{text}</p>
      </article>
    );
  },
};
