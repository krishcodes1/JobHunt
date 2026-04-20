import React from 'react';
import type { PipelineState } from '../types';

type PillVariant = 'neutral' | 'neutral-dim' | 'accent' | 'warning' | 'success' | 'error';

interface PillStyle {
  variant: PillVariant;
  label: string;
}

/**
 * Map the seven canonical pipeline states to the existing design-token
 * palette (jh-pill--*). A couple of notes on the choices:
 *   - early states (applied, response, phone_screen) use neutral/accent —
 *     they climb in saturation so "further along" reads at a glance;
 *   - onsite jumps to warning (amber) because active interviews are the
 *     spotlight state — the thing a user scanning their list wants to find;
 *   - offer is unambiguously success green; rejected is error red; ghosted
 *     dims back to neutral so a list of ghosts doesn't visually dominate.
 *
 * `neutral-dim` is the one new class added here — used only for `ghosted`
 * so it reads as "dead to us" without being alarming.
 */
const STYLES: Record<PipelineState, PillStyle> = {
  applied:      { variant: 'neutral',     label: 'Applied' },
  response:     { variant: 'accent',      label: 'Response' },
  phone_screen: { variant: 'accent',      label: 'Phone screen' },
  onsite:       { variant: 'warning',     label: 'Onsite' },
  offer:        { variant: 'success',     label: 'Offer' },
  rejected:     { variant: 'error',       label: 'Rejected' },
  ghosted:      { variant: 'neutral-dim', label: 'Ghosted' },
};

export function PipelinePill(props: { state: PipelineState; title?: string }) {
  const style = STYLES[props.state];
  return (
    <span
      className={`jh-pill jh-pill--${style.variant}`}
      title={props.title ?? `Pipeline: ${style.label}`}
    >
      {style.label}
    </span>
  );
}
