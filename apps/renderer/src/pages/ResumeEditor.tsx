import React, { useEffect, useState } from 'react';
import { MarkdownEditor } from '../components/MarkdownEditor';
import { Icon } from '../components/Icon';
import { api } from '../ipc';

export function ResumeEditor() {
  const [baseMd, setBaseMd] = useState('');
  const [allSkillsMd, setAllSkillsMd] = useState('');
  const [saved, setSaved] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.resume.get()
      .then(r => {
        if (r) { setBaseMd(r.base_md); setAllSkillsMd(r.all_skills_md); }
        setLoading(false);
      })
      .catch(e => {
        console.error('resume:get failed', e);
        setError(e?.message ?? String(e));
        setLoading(false);
      });
  }, []);

  async function save() {
    try {
      setError(null);
      await api.resume.save({ base_md: baseMd, all_skills_md: allSkillsMd });
      setSaved(true);
      setTimeout(() => setSaved(false), 1800);
    } catch (e: any) {
      console.error('resume:save failed', e);
      setError(e?.message ?? String(e));
    }
  }

  return (
    <div className="jh-page">
      <header className="jh-page__header">
        <h1 className="jh-page__title">Your resume</h1>
        <p className="jh-page__subtitle">
          JobHunt tailors a copy of this for every job you apply to. Keep the base version
          comprehensive — each application is customized from it. Bullets and skills are
          only reordered and reworded; nothing is invented.
        </p>
      </header>

      {error && (
        <div className="jh-banner jh-banner--error" role="alert">
          <span className="jh-banner__icon"><Icon.Warning /></span>
          <span>{error}</span>
        </div>
      )}

      <section className="jh-section">
        <div className="jh-section__title">Base resume</div>
        <p className="jh-section__hint">
          Markdown. Use <code>#</code> for your name, <code>##</code> for sections
          (<code>Experience</code>, <code>Projects</code>, <code>Skills</code>),
          and <code>-</code> for bullet points.
        </p>
        <div className="jh-md-editor">
          <MarkdownEditor value={baseMd} onChange={setBaseMd} height={440} />
        </div>
      </section>

      <section className="jh-section">
        <div className="jh-section__title">Skills list</div>
        <p className="jh-section__hint">
          Every skill you're comfortable claiming on a resume, comma-separated or one per
          line. When tailoring, JobHunt only adds keywords from this list — it won't
          fabricate anything you didn't put here.
        </p>
        <div className="jh-md-editor">
          <MarkdownEditor value={allSkillsMd} onChange={setAllSkillsMd} height={160} />
        </div>
      </section>

      <div className="jh-save-row">
        <button className="jh-btn jh-btn--primary" onClick={save} disabled={loading}>
          Save resume
        </button>
        {saved && (
          <span className="jh-saved-indicator">
            <Icon.Check /> Saved
          </span>
        )}
      </div>
    </div>
  );
}
