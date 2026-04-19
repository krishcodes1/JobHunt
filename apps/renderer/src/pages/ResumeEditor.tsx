import React, { useEffect, useState } from 'react';
import { MarkdownEditor } from '../components/MarkdownEditor';
import { api } from '../ipc';

export function ResumeEditor() {
  const [baseMd, setBaseMd] = useState('');
  const [allSkillsMd, setAllSkillsMd] = useState('');
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    api.resume.get().then(r => {
      if (r) { setBaseMd(r.base_md); setAllSkillsMd(r.all_skills_md); }
    }).catch(e => console.error('resume:get failed', e));
  }, []);

  async function save() {
    try {
      await api.resume.save({ base_md: baseMd, all_skills_md: allSkillsMd });
      setSaved(true); setTimeout(() => setSaved(false), 1500);
    } catch (e) {
      console.error('resume:save failed', e);
    }
  }

  return <div style={{ padding: 24 }}>
    <h2>Base Resume (Markdown)</h2>
    <MarkdownEditor value={baseMd} onChange={setBaseMd} height={400} />
    <h2 style={{ marginTop: 24 }}>All Skills (comma-separated or one per line)</h2>
    <MarkdownEditor value={allSkillsMd} onChange={setAllSkillsMd} height={160} />
    <button onClick={save} style={{ marginTop: 16 }}>Save</button>
    {saved && <span style={{ marginLeft: 12, color: 'green' }}>Saved</span>}
  </div>;
}
