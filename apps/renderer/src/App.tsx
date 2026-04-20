import React, { useEffect, useState } from 'react';
import { Dashboard } from './pages/Dashboard';
import { ResumeEditor } from './pages/ResumeEditor';
import { Profile } from './pages/Profile';
import { JobDetail } from './pages/JobDetail';
import { CredentialModal, CredentialModalMode, CredentialModalContext } from './components/CredentialModal';
import { api } from './ipc';

type View = { name: 'dashboard' } | { name: 'resume' } | { name: 'profile' } | { name: 'job'; id: number };

export function App() {
  const [view, setView] = useState<View>({ name: 'dashboard' });
  const [modalMode, setModalMode] = useState<CredentialModalMode | null>(null);
  const [modalContext, setModalContext] = useState<CredentialModalContext | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const navigate = (v: View) => (e?: React.MouseEvent) => {
    e?.preventDefault();
    setView(v);
  };

  useEffect(() => {
    const off = api.apply.onProgress(ev => {
      const anyEv = ev as any;
      const application_id = typeof anyEv.application_id === 'number' ? anyEv.application_id : -1;
      if (application_id < 0 && (ev.stage === 'needs_login' || ev.stage === 'needs_signup' || ev.stage === 'needs_code')) return;

      if (ev.stage === 'needs_login') {
        setModalContext({ application_id, domain: anyEv.domain ?? '', email_hint: anyEv.email_hint ?? null });
        setModalMode('login');
      } else if (ev.stage === 'needs_signup') {
        setModalContext({ application_id, domain: anyEv.domain ?? '', email: anyEv.email ?? '', suggested_password: anyEv.suggested_password ?? '' });
        setModalMode('signup');
      } else if (ev.stage === 'needs_code') {
        setModalContext({ application_id, domain: anyEv.domain ?? '' });
        setModalMode('code');
      } else if (ev.stage === 'account_saved') {
        setToast(`Saved credentials for ${anyEv.domain}`);
        setTimeout(() => setToast(null), 3500);
      }
    });
    return () => { off?.(); };
  }, []);

  return (
    <div className="jh-app">
      <nav className="jh-nav" aria-label="Primary">
        <div className="jh-nav__brand">JobHunt</div>
        <a href="#" className="jh-nav__link"
          aria-current={view.name === 'dashboard' || view.name === 'job' ? 'page' : undefined}
          onClick={navigate({ name: 'dashboard' })}>
          Applications
        </a>
        <a href="#" className="jh-nav__link"
          aria-current={view.name === 'resume' ? 'page' : undefined}
          onClick={navigate({ name: 'resume' })}>
          Resume
        </a>
        <a href="#" className="jh-nav__link"
          aria-current={view.name === 'profile' ? 'page' : undefined}
          onClick={navigate({ name: 'profile' })}>
          Profile
        </a>
      </nav>
      <main>
        {view.name === 'dashboard' && (
          <Dashboard
            onOpenJob={id => setView({ name: 'job', id })}
            onGoResume={navigate({ name: 'resume' })}
          />
        )}
        {view.name === 'resume' && <ResumeEditor />}
        {view.name === 'profile' && <Profile />}
        {view.name === 'job' && (
          <JobDetail jobId={view.id} onBack={() => setView({ name: 'dashboard' })} />
        )}
      </main>

      <CredentialModal
        mode={modalMode}
        context={modalContext}
        onClose={() => { setModalMode(null); setModalContext(null); }}
      />

      {toast && <div className="jh-toast" role="status">{toast}</div>}
    </div>
  );
}
