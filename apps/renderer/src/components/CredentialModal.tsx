import React, { useEffect, useRef, useState } from 'react';
import { api } from '../ipc';
import { Icon } from './Icon';

export type CredentialModalMode = 'login' | 'signup' | 'code';

export interface CredentialModalContext {
  application_id: number;
  domain: string;
  // Login
  email_hint?: string | null;
  // Signup
  suggested_password?: string;
  email?: string;
}

interface Props {
  mode: CredentialModalMode | null;  // null = closed
  context: CredentialModalContext | null;
  onClose: () => void;
}

export function CredentialModal({ mode, context, onClose }: Props) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [remember, setRemember] = useState(true);
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const firstInputRef = useRef<HTMLInputElement>(null);

  // Reset form when a new prompt opens
  useEffect(() => {
    if (!mode || !context) return;
    setError(null);
    setSubmitting(false);
    setCode('');
    if (mode === 'login') {
      setEmail(context.email_hint ?? '');
      setPassword('');
      setRemember(true);
      setShowPassword(false);
    } else if (mode === 'signup') {
      setEmail(context.email ?? '');
      setPassword(context.suggested_password ?? '');
      setShowPassword(true); // show the generated one so the user can memorize/save
    }
    // Focus the first input shortly after mount. For login/signup this is the
    // email; for code mode it's the code input.
    setTimeout(() => firstInputRef.current?.focus(), 50);
  }, [mode, context?.application_id, context?.domain]);

  // ESC closes the modal (same behavior as Cancel button)
  useEffect(() => {
    if (!mode) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        void handleCancel();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // handleCancel closes over `mode`/`context` and is stable-enough for this purpose
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, context?.application_id]);

  if (!mode || !context) return null;

  const title =
    mode === 'login'  ? `Sign in to ${context.domain}` :
    mode === 'signup' ? `Create an account on ${context.domain}` :
                        `Enter verification code`;

  const submitLabel =
    mode === 'login'  ? 'Sign in' :
    mode === 'signup' ? 'Create account' :
                        'Submit code';

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!context || !mode) return;
    setSubmitting(true); setError(null);
    try {
      if (mode === 'login') {
        await api.applyContinue.provideLogin({
          application_id: context.application_id,
          email, password, remember,
        });
      } else if (mode === 'signup') {
        await api.applyContinue.provideSignup({
          application_id: context.application_id,
          email, password,
        });
      } else {
        await api.applyContinue.provideCode({
          application_id: context.application_id,
          code,
        });
      }
      onClose();
    } catch (err: any) {
      setError(err?.message ?? String(err));
      setSubmitting(false);
    }
  }

  async function handleCancel() {
    if (!context || !mode) return;
    try {
      await api.applyContinue.cancel({ application_id: context.application_id, kind: mode });
    } catch { /* ignore — flow will clean up */ }
    onClose();
  }

  const subtitle =
    mode === 'login' ?
      'JobHunt will sign you in so it can continue filling the application form.' :
    mode === 'signup' ?
      `JobHunt generated a strong password. Save it somewhere secure — you'll need it to sign in later.` :
      `Check your email or phone for the code this site just sent.`;

  return (
    <div className="jh-modal__backdrop" role="dialog" aria-modal>
      <div className="jh-modal">
        <form onSubmit={handleSubmit}>
          <div className="jh-modal__title">{title}</div>
          <p className="jh-modal__subtitle">{subtitle}</p>

          {mode !== 'code' && (
            <>
              <label className="jh-field">
                <span className="jh-field__label">Email</span>
                <input
                  ref={firstInputRef}
                  className="jh-input"
                  type="email"
                  value={email}
                  onChange={e => setEmail(e.target.value)}
                  disabled={submitting}
                  required
                  autoComplete="username"
                />
              </label>
              <label className="jh-field">
                <span className="jh-field__label">Password</span>
                <div className="jh-input-with-toggle">
                  <input
                    className="jh-input"
                    type={showPassword ? 'text' : 'password'}
                    value={password}
                    onChange={e => setPassword(e.target.value)}
                    disabled={submitting}
                    required
                    autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                  />
                  <button
                    type="button"
                    className="jh-btn jh-btn--ghost jh-btn--sm jh-btn--icon"
                    onClick={() => setShowPassword(s => !s)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    title={showPassword ? 'Hide password' : 'Show password'}
                  >
                    {showPassword ? <Icon.EyeOff size={16} /> : <Icon.Eye size={16} />}
                  </button>
                </div>
              </label>
              {mode === 'login' && (
                <label className="jh-checkbox">
                  <input
                    type="checkbox"
                    checked={remember}
                    onChange={e => setRemember(e.target.checked)}
                    disabled={submitting}
                  />
                  <span>Remember this login for {context.domain}</span>
                </label>
              )}
            </>
          )}

          {mode === 'code' && (
            <label className="jh-field">
              <span className="jh-field__label">Code</span>
              <input
                ref={firstInputRef}
                className="jh-input jh-input--code"
                value={code}
                onChange={e => setCode(e.target.value.replace(/\D/g, ''))}
                inputMode="numeric"
                autoComplete="one-time-code"
                placeholder="123456"
                disabled={submitting}
                required
              />
            </label>
          )}

          {error && (
            <div className="jh-banner jh-banner--error" role="alert" style={{ marginTop: 'var(--jh-s-3)' }}>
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

          <div className="jh-modal__footer">
            <button type="button" className="jh-btn jh-btn--ghost jh-modal__cancel" onClick={handleCancel} disabled={submitting}>
              Cancel
            </button>
            <button type="submit" className="jh-btn jh-btn--primary" disabled={submitting}>
              {submitting ? 'Working…' : submitLabel}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
