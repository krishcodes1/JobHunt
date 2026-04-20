import React, { useEffect, useRef, useState } from 'react';
import { Dashboard } from './pages/Dashboard';
import { ResumeEditor } from './pages/ResumeEditor';
import { Profile } from './pages/Profile';
import { JobDetail } from './pages/JobDetail';
import { Searches } from './pages/Searches';
import { InterviewPrep } from './pages/InterviewPrep';
import { CredentialModal, CredentialModalMode, CredentialModalContext } from './components/CredentialModal';
import { api } from './ipc';

type View =
  | { name: 'dashboard' }
  | { name: 'resume' }
  | { name: 'profile' }
  | { name: 'searches' }
  | { name: 'job'; id: number }
  | { name: 'interview-prep'; id: number };

interface Toast { id: number; message: string; }

export function App() {
  const [view, setView] = useState<View>({ name: 'dashboard' });
  const [modalMode, setModalMode] = useState<CredentialModalMode | null>(null);
  const [modalContext, setModalContext] = useState<CredentialModalContext | null>(null);
  const [toast, setToast] = useState<Toast | null>(null);
  const toastTimer = useRef<number | null>(null);
  const toastSeq = useRef(0);

  const navigate = (v: View) => (e?: React.MouseEvent) => {
    e?.preventDefault();
    setView(v);
  };

  const showToast = (message: string) => {
    toastSeq.current += 1;
    const id = toastSeq.current;
    setToast({ id, message });
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => {
      setToast(curr => (curr?.id === id ? null : curr));
      toastTimer.current = null;
    }, 3500);
  };

  useEffect(() => () => {
    if (toastTimer.current !== null) window.clearTimeout(toastTimer.current);
  }, []);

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
        showToast(`Saved credentials for ${anyEv.domain ?? 'site'}`);
      }
    });
    return () => { off?.(); };
  }, []);

  return (
    <div className="jh-app">
      <nav className="jh-nav" aria-label="Primary">
        <div className="jh-nav__brand">JobHunt</div>
        <a href="#" className="jh-nav__link"
          aria-current={view.name === 'dashboard' || view.name === 'job' || view.name === 'interview-prep' ? 'page' : undefined}
          onClick={navigate({ name: 'dashboard' })}>
          Applications
        </a>
        <a href="#" className="jh-nav__link"
          aria-current={view.name === 'searches' ? 'page' : undefined}
          onClick={navigate({ name: 'searches' })}>
          Searches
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
        {view.name === 'searches' && <Searches onToast={showToast} />}
        {view.name === 'job' && (
          <JobDetail
            jobId={view.id}
            onBack={() => setView({ name: 'dashboard' })}
            onOpenPrep={id => setView({ name: 'interview-prep', id })}
          />
        )}
        {view.name === 'interview-prep' && (
          <InterviewPrep
            jobId={view.id}
            onBack={() => setView({ name: 'job', id: view.id })}
          />
        )}
      </main>

      <CredentialModal
        mode={modalMode}
        context={modalContext}
        onClose={() => { setModalMode(null); setModalContext(null); }}
      />

      {toast && (
        <div className="jh-toast" role="status" key={toast.id}>
          {toast.message}
        </div>
      )}
    </div>
  );
}
