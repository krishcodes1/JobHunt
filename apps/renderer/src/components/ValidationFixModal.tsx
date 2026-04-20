import React, { useEffect, useMemo, useRef, useState } from 'react';
import { api, type ValidationProblemField, type SubmitOutcome } from '../ipc';
import { Icon } from './Icon';

export interface ValidationFixContext {
  application_id: number;
  domain: string;
  screenshot_path: string | null;
  problem_fields: ValidationProblemField[];
  retry_count: number;
  max_retries: number;
}

interface Props {
  open: boolean;
  context: ValidationFixContext | null;
  onClose: () => void;
  /** Called when retrySubmit returns. The outer app re-reads the application
   *  so the review panel reflects the new outcome. */
  onResult: (result: SubmitOutcome) => void;
}

/**
 * Modal shown when submit triggered validation errors. The user fills in the
 * missing values for each flagged input, then clicks "Retry submit" to push
 * them into the live page and re-submit without leaving JobHunt.
 *
 * Mirrors the structure of CredentialModal (same backdrop, same footer) so
 * the visual language stays consistent across pause kinds.
 */
export function ValidationFixModal({ open, context, onClose, onResult }: Props) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const firstInputRef = useRef<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | null>(null);

  // Reset form whenever a new prompt opens (new application_id or retry_count).
  useEffect(() => {
    if (!open || !context) return;
    setValues({});
    setError(null);
    setSubmitting(false);
    setTimeout(() => firstInputRef.current?.focus(), 60);
  }, [open, context?.application_id, context?.retry_count]);

  // ESC cancels — same shortcut as CredentialModal.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); void handleCancel(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, context?.application_id]);

  const attemptsLeft = useMemo(() => {
    if (!context) return 0;
    return Math.max(0, context.max_retries - context.retry_count + 1);
  }, [context]);

  if (!open || !context) return null;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!context) return;
    setSubmitting(true); setError(null);
    try {
      // Build a selector→field map so we can attach the original field shape
      // to each fill — the write-side uses `field.type` to pick between
      // selectOption / click-opener-then-option / check / fill.
      const fieldBySelector = new Map(context.problem_fields.map(f => [f.selector, f]));
      const fills = Object.entries(values)
        .filter(([, v]) => typeof v === 'string' && v.trim().length > 0)
        .map(([selector, value]) => {
          const field = fieldBySelector.get(selector);
          return field ? { selector, value, field } : { selector, value };
        });
      const result = await api.applyContinue.provideValidationFix({
        application_id: context.application_id,
        fills,
      }) as unknown as SubmitOutcome;
      onResult(result);
      onClose();
    } catch (err: any) {
      setError(err?.message ?? String(err));
      setSubmitting(false);
    }
  }

  async function handleCancel() {
    if (!context) return;
    try {
      await api.applyContinue.cancel({ application_id: context.application_id, kind: 'validation_fix' });
    } catch { /* ignore — flow will clean up */ }
    onClose();
  }

  const { problem_fields, screenshot_path, domain, retry_count, max_retries } = context;
  const title = `Fix ${problem_fields.length} field${problem_fields.length === 1 ? '' : 's'} on ${domain}`;
  const subtitle =
    `${domain} rejected the submission — ${problem_fields.length} required field${problem_fields.length === 1 ? '' : 's'} ${problem_fields.length === 1 ? 'needs' : 'need'} a value. ` +
    `Fill them below and JobHunt will retry. ` +
    `${attemptsLeft > 0 ? `${attemptsLeft} attempt${attemptsLeft === 1 ? '' : 's'} remaining.` : ''}`;

  return (
    <div className="jh-modal__backdrop" role="dialog" aria-modal>
      <div className="jh-modal jh-modal--validation">
        <form onSubmit={handleSubmit}>
          <div className="jh-modal__title">{title}</div>
          <p className="jh-modal__subtitle">{subtitle}</p>

          {screenshot_path && (
            <div className="jh-modal__screenshot-wrap">
              <img
                src={`jh-file://${screenshot_path}`}
                alt={`Post-submit screenshot of ${domain}`}
                className="jh-modal__screenshot"
              />
              <p className="jh-modal__screenshot-caption">
                What JobHunt saw after clicking Submit. The fields below are the ones
                the site flagged as missing or invalid.
              </p>
            </div>
          )}

          <div className="jh-modal__validation-list">
            {problem_fields.map((field, idx) => {
              const isFirst = idx === 0;
              const refProp = isFirst
                ? (el: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | null) => {
                    firstInputRef.current = el;
                  }
                : undefined;
              return (
                <label key={`${field.selector}-${idx}`} className="jh-field">
                  <span className="jh-field__label">{field.label || 'Unnamed field'}</span>
                  <span className="jh-field__hint" style={{ color: 'var(--jh-error-text)' }}>
                    {field.errorMessage}
                  </span>
                  <ValidationInput
                    field={field}
                    value={values[field.selector] ?? ''}
                    onChange={v => setValues(prev => ({ ...prev, [field.selector]: v }))}
                    disabled={submitting}
                    innerRef={refProp}
                  />
                </label>
              );
            })}
          </div>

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

          <p className="jh-modal__subtitle" style={{ margin: 'var(--jh-s-4) 0 0' }}>
            Retry {retry_count} of {max_retries}. If it still fails, JobHunt will
            hand the form back to you with the final screenshot so you can finish
            in the live browser.
          </p>

          <div className="jh-modal__footer">
            <button
              type="button"
              className="jh-btn jh-btn--ghost jh-modal__cancel"
              onClick={handleCancel}
              disabled={submitting}
            >
              Cancel — I'll fix in the live browser
            </button>
            <button
              type="submit"
              className="jh-btn jh-btn--primary"
              disabled={submitting}
            >
              {submitting ? 'Submitting…' : 'Retry submit'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

interface InputProps {
  field: ValidationProblemField;
  value: string;
  onChange: (v: string) => void;
  disabled: boolean;
  innerRef?: (el: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | null) => void;
}

/**
 * Picks the right HTML control for a problem field:
 *   - options[] → <select> with a leading empty option
 *   - type === 'textarea' → <textarea>
 *   - everything else → <input type={type}>
 *
 * `checkbox` and `radio` fall through to a text input for now — they're
 * uncommon in required-field validation gaps and need option labels we
 * don't always have. Users can still override via the live browser.
 */
function ValidationInput({ field, value, onChange, disabled, innerRef }: InputProps) {
  if (field.options && field.options.length > 0) {
    return (
      <select
        ref={innerRef as any}
        className="jh-input"
        value={value}
        onChange={e => onChange(e.target.value)}
        disabled={disabled}
      >
        <option value="">Select an option…</option>
        {field.options.map((opt, i) => (
          <option key={i} value={opt}>{opt}</option>
        ))}
      </select>
    );
  }
  if (field.type === 'textarea') {
    return (
      <textarea
        ref={innerRef as any}
        className="jh-input"
        rows={3}
        value={value}
        onChange={e => onChange(e.target.value)}
        disabled={disabled}
      />
    );
  }
  // text / email / tel / url / file / other — fall through to a text input.
  // We never ship a <input type="file"> here because the recovery loop can't
  // carry a File object through IPC; a file-only validation failure has to
  // be handled in the live browser.
  const inputType =
    field.type === 'email' ? 'email' :
    field.type === 'tel'   ? 'tel' :
    field.type === 'url'   ? 'url' :
                             'text';
  return (
    <input
      ref={innerRef as any}
      type={inputType}
      className="jh-input"
      value={value}
      onChange={e => onChange(e.target.value)}
      disabled={disabled}
    />
  );
}
