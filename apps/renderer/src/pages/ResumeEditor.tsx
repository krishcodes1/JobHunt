import React, { useEffect, useState } from 'react';
import { MarkdownEditor } from '../components/MarkdownEditor';
import { Icon } from '../components/Icon';
import { EnrichGitHubModal } from '../components/EnrichGitHubModal';
import { api, type EnrichFragment } from '../ipc';

export function ResumeEditor() {
  const [baseMd, setBaseMd] = useState('');
  const [allSkillsMd, setAllSkillsMd] = useState('');
  const [saved, setSaved] = useState(false);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [githubUrl, setGithubUrl] = useState('');
  const [enrichOpen, setEnrichOpen] = useState(false);
  const [enrichNotice, setEnrichNotice] = useState<string | null>(null);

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
    // Pull the user's github_url for pre-fill in the enrich modal. Failures
    // are silent — the user can still type their username by hand.
    api.profile.get()
      .then(p => { if (p?.github_url) setGithubUrl(p.github_url); })
      .catch(err => console.warn('profile:get failed (enrich prefill)', err));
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

  async function handleUpload() {
    try {
      setError(null);
      setUploading(true);
      const res = await api.resume.importFromFile();
      if (res) {
        setBaseMd(res.base_md);
        setAllSkillsMd(res.all_skills_md);
      }
    } catch (e: any) {
      console.error('resume:importFromFile failed', e);
      setError(e?.message ?? String(e));
    } finally {
      setUploading(false);
    }
  }

  async function handleEnrichApply(fragment: EnrichFragment, acceptedIds: string[]) {
    // Merge happens in main via IPC so both sides share a single source of
    // truth for the merge logic. The renderer replaces the editor state
    // with the merged Markdown but does NOT auto-save — the user still has
    // to click Save resume.
    try {
      setError(null);
      const res = await api.enrich.merge({
        base_md: baseMd,
        suggestions: fragment.suggestions,
        accepted_ids: acceptedIds,
      });
      setBaseMd(res.merged_md);
      const applied = res.applied.length;
      setEnrichNotice(
        applied > 0
          ? `Merged ${applied} GitHub suggestion${applied === 1 ? '' : 's'}. Review and Save to keep.`
          : 'No suggestions were selected — nothing changed.',
      );
    } catch (e: any) {
      console.error('enrich:merge failed', e);
      setError(e?.message ?? String(e));
    }
  }

  return (
    <div className="jh-page jh-page--dense">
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
          <span className="jh-banner__body">{error}</span>
          <button
            type="button"
            className="jh-banner__dismiss"
            aria-label="Dismiss error"
            onClick={() => setError(null)}
          >
            <Icon.Close size={14} />
          </button>
        </div>
      )}

      {enrichNotice && (
        <div className="jh-banner jh-banner--info" role="status">
          <span className="jh-banner__icon"><Icon.Check /></span>
          <span className="jh-banner__body">{enrichNotice}</span>
          <button
            type="button"
            className="jh-banner__dismiss"
            aria-label="Dismiss notice"
            onClick={() => setEnrichNotice(null)}
          >
            <Icon.Close size={14} />
          </button>
        </div>
      )}

      <section className="jh-upload">
        <div className="jh-upload__body">
          <div className="jh-upload__title">Upload your existing resume</div>
          <p className="jh-upload__hint">
            PDF or DOCX. JobHunt converts it to Markdown preserving every word exactly —
            you can still edit below before saving.
          </p>
        </div>
        <button
          className="jh-btn jh-btn--ghost"
          onClick={handleUpload}
          disabled={uploading}
        >
          {uploading ? 'Parsing…' : 'Upload resume'}
        </button>
      </section>

      <section className="jh-upload">
        <div className="jh-upload__body">
          <div className="jh-upload__title">Import from GitHub</div>
          <p className="jh-upload__hint">
            Pull your top public repositories and draft a <code>## Projects</code>{' '}
            section. Every suggestion is previewed before it merges — your saved
            resume is untouched until you click <strong>Save resume</strong>.
          </p>
        </div>
        <button
          className="jh-btn jh-btn--ghost"
          onClick={() => setEnrichOpen(true)}
        >
          Import from GitHub
        </button>
      </section>

      <EnrichGitHubModal
        open={enrichOpen}
        defaultUsername={githubUrl}
        onApply={handleEnrichApply}
        onClose={() => setEnrichOpen(false)}
      />

      <section className="jh-section">
        <div className="jh-section__title">
          Base resume <span className="jh-required" aria-hidden="true">*</span>
        </div>
        <p className="jh-section__hint">
          Required before you can apply to anything. Markdown — use <code>#</code> for
          your name, <code>##</code> for sections (<code>Experience</code>,{' '}
          <code>Projects</code>, <code>Skills</code>), and <code>-</code> for bullet points.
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
