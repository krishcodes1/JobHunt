import React, { useEffect, useState } from 'react';
import { api, type Search, type SearchWithCounts, type SearchRunSummary } from '../ipc';
import { SearchCard } from '../components/SearchCard';
import { SearchEditor, type SearchEditorValue } from '../components/SearchEditor';
import { Icon } from '../components/Icon';

type EditorState =
  | { mode: 'closed' }
  | { mode: 'create' }
  | { mode: 'edit'; initial: Search };

export function Searches(props: { onToast?: (msg: string) => void }) {
  const [items, setItems] = useState<SearchWithCounts[]>([]);
  const [loading, setLoading] = useState(true);
  const [editor, setEditor] = useState<EditorState>({ mode: 'closed' });
  const [saving, setSaving] = useState(false);
  const [runningId, setRunningId] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [lastSummary, setLastSummary] = useState<SearchRunSummary | null>(null);

  const reload = () => {
    setLoading(true);
    api.search
      .list()
      .then(setItems)
      .catch(e => { console.error('search:list failed', e); setErr(e?.message ?? String(e)); })
      .finally(() => setLoading(false));
  };

  useEffect(() => { reload(); }, []);

  const onCreate = () => { setEditor({ mode: 'create' }); setErr(null); };
  const onEdit = (id: number) => {
    const s = items.find(x => x.id === id);
    if (s) setEditor({ mode: 'edit', initial: s });
  };

  const onSave = async (value: SearchEditorValue) => {
    setSaving(true); setErr(null);
    try {
      if (editor.mode === 'edit') {
        await api.search.update({ id: editor.initial.id, name: value.name, filters: value.filters });
        props.onToast?.('Search updated');
      } else {
        await api.search.create({ name: value.name, filters: value.filters });
        props.onToast?.('Search created');
      }
      setEditor({ mode: 'closed' });
      reload();
    } catch (e: any) {
      setErr(e?.message ?? String(e));
    } finally {
      setSaving(false);
    }
  };

  const onDelete = async (id: number) => {
    if (!window.confirm('Delete this search? Matched jobs will remain in your Applications history.')) return;
    try {
      await api.search.delete(id);
      props.onToast?.('Search deleted');
      reload();
    } catch (e: any) {
      setErr(e?.message ?? String(e));
    }
  };

  const onRun = async (id: number) => {
    setRunningId(id); setErr(null); setLastSummary(null);
    try {
      const summary = await api.search.run(id);
      setLastSummary(summary);
      const suffix = summary.failures.length > 0 ? ` (${summary.failures.length} failed)` : '';
      if (summary.new_matches === 0) {
        props.onToast?.(`No new matches${suffix}`);
      } else {
        props.onToast?.(`${summary.new_matches} new match${summary.new_matches === 1 ? '' : 'es'}${suffix}`);
      }
      reload();
    } catch (e: any) {
      setErr(e?.message ?? String(e));
    } finally {
      setRunningId(null);
    }
  };

  if (editor.mode !== 'closed') {
    return (
      <div className="jh-page">
        <header className="jh-page__header">
          <button type="button" className="jh-back" onClick={() => setEditor({ mode: 'closed' })}>
            <Icon.ArrowLeft size={14} /> Back to searches
          </button>
          <h1 className="jh-page__title">
            {editor.mode === 'edit' ? 'Edit search' : 'New search'}
          </h1>
        </header>
        <SearchEditor
          initial={editor.mode === 'edit' ? editor.initial : null}
          onCancel={() => setEditor({ mode: 'closed' })}
          onSave={onSave}
          busy={saving}
        />
        {err && <div className="jh-form-error" role="alert"><span className="jh-banner__body">{err}</span></div>}
      </div>
    );
  }

  return (
    <div className="jh-page">
      <header className="jh-page__header">
        <h1 className="jh-page__title">Searches</h1>
        <p className="jh-page__subtitle">
          Save target-company lists and let JobHunt poll their Greenhouse and Lever
          boards. Matches surface in the Applications tab as normal cards you can
          one-click Apply on.
        </p>
      </header>

      <div className="jh-searches__actions">
        <button type="button" className="jh-btn jh-btn--primary" onClick={onCreate}>
          New search
        </button>
      </div>

      {err && (
        <div className="jh-form-error" role="alert">
          <span className="jh-banner__body">{err}</span>
          <button type="button" className="jh-banner__dismiss" aria-label="Dismiss" onClick={() => setErr(null)}>
            <Icon.Close size={14} />
          </button>
        </div>
      )}

      {lastSummary && lastSummary.failures.length > 0 && (
        <div className="jh-banner jh-banner--warning" role="status">
          <Icon.Warning size={14} className="jh-banner__icon" />
          <div className="jh-banner__body">
            <strong>{lastSummary.failures.length}</strong> compan{lastSummary.failures.length === 1 ? 'y' : 'ies'} failed to fetch:&nbsp;
            {lastSummary.failures.map(f => `${f.ats}/${f.company} (${f.reason})`).join('; ')}
          </div>
          <button type="button" className="jh-banner__dismiss" aria-label="Dismiss" onClick={() => setLastSummary(null)}>
            <Icon.Close size={14} />
          </button>
        </div>
      )}

      {loading ? (
        <div className="jh-empty"><span>Loading…</span></div>
      ) : items.length === 0 ? (
        <div className="jh-empty">
          <div className="jh-empty__icon"><Icon.Doc size={36} /></div>
          <p className="jh-empty__title">No saved searches yet</p>
          <p className="jh-empty__body">
            Create a search to poll Greenhouse and Lever boards for roles that match
            your keywords.
          </p>
        </div>
      ) : (
        <div className="jh-search-list">
          {items.map(s => (
            <SearchCard
              key={s.id}
              search={s}
              running={runningId === s.id}
              onRun={onRun}
              onEdit={onEdit}
              onDelete={onDelete}
            />
          ))}
        </div>
      )}
    </div>
  );
}
