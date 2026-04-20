import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { api, type InterviewPrepDetail, type InterviewPrepRow, type PrepPack, type RoundType } from '../ipc';
import { Icon } from '../components/Icon';
import { PrepCard } from '../components/PrepCard';

type LoadState = 'idle' | 'generating' | 'ready' | 'error';

interface Props {
  jobId: number;
  onBack: () => void;
}

const ROUND_OPTIONS: Array<{ value: RoundType; label: string; hint: string }> = [
  { value: 'behavioral', label: 'Behavioral', hint: 'STAR-style stories rooted in your resume' },
  { value: 'technical', label: 'Technical', hint: 'Deep-dive questions + 5 flashcards' },
  { value: 'onsite', label: 'Onsite', hint: 'Mix of behavioral and technical, broader breadth' },
];

function formatTimestamp(s: number): string {
  try {
    const d = new Date(s * 1000);
    return d.toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

function roundLabel(r: string): string {
  return r.charAt(0).toUpperCase() + r.slice(1);
}

/** Quick-and-dirty capitalization check: tokenize evidence text and see if any */
/** token is in the top-level fabrication flag list. Used to mark talking points */
/** and flashcards with a warning chip without re-running the guard in the UI. */
function hasFlag(text: string, flags: string[]): boolean {
  if (!flags.length || !text) return false;
  const tokens = text.match(/\b[A-Z][A-Za-z0-9+#]{1,}/g) ?? [];
  return tokens.some(t => flags.includes(t));
}

export function InterviewPrep({ jobId, onBack }: Props) {
  const [round, setRound] = useState<RoundType>('behavioral');
  const [state, setState] = useState<LoadState>('idle');
  const [error, setError] = useState<string | null>(null);
  const [active, setActive] = useState<InterviewPrepDetail | null>(null);
  const [history, setHistory] = useState<InterviewPrepRow[]>([]);
  const [jobMeta, setJobMeta] = useState<{ title: string | null; company: string | null } | null>(null);

  const refreshHistory = useCallback(async () => {
    try {
      const list = await api.interviewPrep.listByJob(jobId);
      setHistory(list);
    } catch (e: any) {
      // history is best-effort; don't block on failure
      console.warn('interviewPrep.listByJob failed', e);
    }
  }, [jobId]);

  // Initial load: pull history + the job title/company for the header via the
  // most recent saved prep OR the application record.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const list = await api.interviewPrep.listByJob(jobId).catch(() => [] as InterviewPrepRow[]);
      if (cancelled) return;
      setHistory(list);
      // If there's an existing latest prep, load it for the header + body.
      if (list.length > 0) {
        const detail = await api.interviewPrep.get(list[0]!.id).catch(() => null);
        if (cancelled) return;
        if (detail) {
          setActive(detail);
          setRound(detail.round_type);
          setState('ready');
          if (detail.job) setJobMeta({ title: detail.job.title, company: detail.job.company });
          return;
        }
      }
      // Otherwise pull job meta via the applications side channel so the
      // header can render while the user has not generated yet.
      const app = await api.application.getByJob(jobId).catch(() => null);
      if (!cancelled && app?.job) setJobMeta({ title: app.job.title, company: app.job.company });
    })();
    return () => { cancelled = true; };
  }, [jobId]);

  const handleGenerate = async () => {
    setState('generating');
    setError(null);
    try {
      const detail = await api.interviewPrep.generate({ job_id: jobId, round_type: round });
      setActive(detail);
      setState('ready');
      if (detail.job) setJobMeta({ title: detail.job.title, company: detail.job.company });
      await refreshHistory();
    } catch (e: any) {
      setError(e?.message ?? String(e));
      setState('error');
    }
  };

  const handleOpenSaved = async (id: number) => {
    setState('generating'); // re-use shimmer for re-fetch
    setError(null);
    try {
      const detail = await api.interviewPrep.get(id);
      if (!detail) throw new Error('This prep pack could not be loaded');
      setActive(detail);
      setRound(detail.round_type);
      setState('ready');
    } catch (e: any) {
      setError(e?.message ?? String(e));
      setState('error');
    }
  };

  const handlePrint = () => {
    // window.print() works in Electron; the user gets the OS print dialog
    // and can pick "Save as PDF". We scope the print styles (@media print)
    // below so only the prep content prints.
    try {
      window.print();
    } catch (e: any) {
      console.warn('print failed', e);
    }
  };

  const pack: PrepPack | null = active?.pack ?? null;
  const flags = useMemo(() => active?.fabrication_flags ?? [], [active]);
  const headerTitle = jobMeta?.title || 'Untitled job';
  const headerCompany = jobMeta?.company || 'Unknown company';

  return (
    <div className="jh-page jh-prep-page">
      <button className="jh-back" onClick={onBack}>
        <Icon.ArrowLeft /> Back to job
      </button>

      <header className="jh-job-header jh-prep-header">
        <div className="jh-prep-header__eyebrow">Interview prep</div>
        <h1 className="jh-job-header__title">{headerTitle}</h1>
        <div className="jh-job-header__meta">
          <span>{headerCompany}</span>
          {active && (
            <>
              <span aria-hidden="true">·</span>
              <span className="jh-pill jh-pill--accent">{roundLabel(active.round_type)}</span>
              <span aria-hidden="true">·</span>
              <span>Generated {formatTimestamp(active.created_at)}</span>
            </>
          )}
        </div>
      </header>

      <div className="jh-banner jh-banner--info" role="note">
        <span className="jh-banner__icon"><Icon.Check /></span>
        <span className="jh-banner__body">
          These are <strong>predicted</strong> questions based on the JD and your resume — not
          guaranteed interview content. Use them to rehearse, not to script.
        </span>
      </div>

      {/* ================================================================== */}
      {/* Generator controls                                                 */}
      {/* ================================================================== */}
      <section className="jh-section jh-prep-controls">
        <div className="jh-section__title">Round type</div>
        <div className="jh-prep-rounds" role="radiogroup" aria-label="Round type">
          {ROUND_OPTIONS.map(opt => {
            const selected = round === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                role="radio"
                aria-checked={selected}
                className={'jh-prep-round' + (selected ? ' is-selected' : '')}
                onClick={() => setRound(opt.value)}
                disabled={state === 'generating'}
              >
                <span className="jh-prep-round__label">{opt.label}</span>
                <span className="jh-prep-round__hint">{opt.hint}</span>
              </button>
            );
          })}
        </div>

        <div className="jh-row jh-prep-actions">
          <button
            type="button"
            className="jh-btn jh-btn--primary"
            onClick={handleGenerate}
            disabled={state === 'generating'}
          >
            {state === 'generating' ? (
              <>
                <Icon.Spinner /> Generating prep pack…
              </>
            ) : active ? (
              <>
                <Icon.Check /> Regenerate for {roundLabel(round)}
              </>
            ) : (
              <>
                <Icon.Check /> Generate prep pack
              </>
            )}
          </button>
          {active && state !== 'generating' && (
            <button
              type="button"
              className="jh-btn jh-btn--ghost"
              onClick={handlePrint}
              aria-label="Open print dialog to save this pack as PDF"
            >
              <Icon.ExternalLink /> Print to PDF
            </button>
          )}
        </div>
      </section>

      {/* ================================================================== */}
      {/* Error banner                                                       */}
      {/* ================================================================== */}
      {state === 'error' && error && (
        <div className="jh-banner jh-banner--error" role="alert">
          <span className="jh-banner__icon"><Icon.Warning /></span>
          <span className="jh-banner__body">Generate failed: {error}</span>
          <button
            type="button"
            className="jh-banner__dismiss"
            aria-label="Dismiss error"
            onClick={() => { setError(null); setState(active ? 'ready' : 'idle'); }}
          >
            <Icon.Close size={14} />
          </button>
        </div>
      )}

      {/* ================================================================== */}
      {/* Generating shimmer                                                 */}
      {/* ================================================================== */}
      {state === 'generating' && !active && (
        <section className="jh-section">
          <div className="jh-skeleton" style={{ height: 60, marginBottom: 12 }} />
          <div className="jh-skeleton" style={{ height: 60, marginBottom: 12 }} />
          <div className="jh-skeleton" style={{ height: 60, marginBottom: 12 }} />
          <div className="jh-skeleton" style={{ height: 60 }} />
        </section>
      )}

      {/* ================================================================== */}
      {/* Empty state — no pack yet                                          */}
      {/* ================================================================== */}
      {state === 'idle' && !active && (
        <section className="jh-empty" style={{ marginTop: 'var(--jh-s-8)' }}>
          <span className="jh-empty__icon"><Icon.Doc size={36} /></span>
          <p className="jh-empty__title">No prep pack yet for this round</p>
          <p className="jh-empty__body">
            Pick a round type above and click <strong>Generate prep pack</strong>. JobHunt
            will read the JD + your resume and produce 8 likely questions, talking points
            tied to your experience, questions to ask the interviewer, and flashcards for
            technical rounds.
          </p>
        </section>
      )}

      {/* ================================================================== */}
      {/* The pack itself                                                    */}
      {/* ================================================================== */}
      {pack && state !== 'generating' && (
        <>
          {flags.length > 0 && (
            <div className="jh-banner jh-banner--warning" role="alert">
              <span className="jh-banner__icon"><Icon.Warning /></span>
              <span className="jh-banner__body">
                Fabrication guard flagged {flags.length === 1 ? 'an unfamiliar entity' : `${flags.length} unfamiliar entities`} in the generated content:{' '}
                <strong>{flags.join(', ')}</strong>. Review carefully before rehearsing — these
                don't appear in your base resume or the JD.
              </span>
            </div>
          )}

          <section className="jh-section jh-prep-section">
            <div className="jh-section__title">Likely questions · 8</div>
            <p className="jh-section__hint">
              A mix of behavioral and technical questions tied to the JD. Each has a
              short note on why it's likely for this role.
            </p>
            <div className="jh-prep-grid">
              {pack.questions.map((q, i) => (
                <PrepCard.Question key={i} index={i} q={q} />
              ))}
            </div>
          </section>

          <section className="jh-section jh-prep-section">
            <div className="jh-section__title">Talking points · from your resume · {pack.talking_points.length}</div>
            <p className="jh-section__hint">
              Bullets on your resume that support specific questions above. Rehearse
              transitioning between the evidence and the question.
            </p>
            <div className="jh-prep-grid">
              {pack.talking_points.map((t, i) => (
                <PrepCard.Talking
                  key={i}
                  index={i}
                  point={t}
                  questionsCount={pack.questions.length}
                  flagged={hasFlag(`${t.topic} ${t.evidence_from_resume}`, flags)}
                />
              ))}
            </div>
          </section>

          <section className="jh-section jh-prep-section">
            <div className="jh-section__title">Questions to ask them · 3</div>
            <p className="jh-section__hint">
              Thoughtful questions grounded in the JD — not generic "what's the culture like?" filler.
            </p>
            <div className="jh-prep-grid">
              {pack.questions_for_them.map((text, i) => (
                <PrepCard.Ask key={i} index={i} text={text} />
              ))}
            </div>
          </section>

          {active?.round_type === 'technical' && pack.flashcards.length > 0 && (
            <section className="jh-section jh-prep-section">
              <div className="jh-section__title">Flashcards · {pack.flashcards.length}</div>
              <p className="jh-section__hint">
                Concept → one-sentence note. Sourced from JD requirements that overlap with your resume.
              </p>
              <div className="jh-prep-grid">
                {pack.flashcards.map((f, i) => (
                  <PrepCard.Flashcard
                    key={i}
                    index={i}
                    card={f}
                    flagged={hasFlag(`${f.concept} ${f.note}`, flags)}
                  />
                ))}
              </div>
            </section>
          )}
        </>
      )}

      {/* ================================================================== */}
      {/* History                                                            */}
      {/* ================================================================== */}
      {history.length > 0 && (
        <section className="jh-section jh-prep-history jh-no-print">
          <div className="jh-section__title">Previous prep packs · {history.length}</div>
          <p className="jh-section__hint">
            Every generation is saved. Click one to load it.
          </p>
          <ul className="jh-prep-history__list">
            {history.map(row => {
              const isActive = active?.id === row.id;
              return (
                <li key={row.id}>
                  <button
                    type="button"
                    className={
                      'jh-prep-history__item' + (isActive ? ' is-active' : '')
                    }
                    onClick={() => handleOpenSaved(row.id)}
                    aria-current={isActive ? 'true' : undefined}
                    disabled={state === 'generating'}
                  >
                    <span className="jh-pill jh-pill--accent">{roundLabel(row.round_type)}</span>
                    <span className="jh-prep-history__time">
                      {formatTimestamp(row.created_at)}
                    </span>
                    {isActive && <span className="jh-prep-history__dot" aria-label="Currently open" />}
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}
