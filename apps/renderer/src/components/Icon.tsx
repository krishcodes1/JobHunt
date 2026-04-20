import React from 'react';

type Props = { size?: number; className?: string };

const base = (size: number, className?: string) => ({
  width: size,
  height: size,
  viewBox: '0 0 24 24',
  fill: 'none' as const,
  stroke: 'currentColor',
  strokeWidth: 2,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  className,
  'aria-hidden': true,
});

export const Icon = {
  ArrowLeft: ({ size = 14, className }: Props) => (
    <svg {...base(size, className)}>
      <line x1="19" y1="12" x2="5" y2="12" />
      <polyline points="12 19 5 12 12 5" />
    </svg>
  ),
  ExternalLink: ({ size = 14, className }: Props) => (
    <svg {...base(size, className)}>
      <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
      <polyline points="15 3 21 3 21 9" />
      <line x1="10" y1="14" x2="21" y2="3" />
    </svg>
  ),
  Check: ({ size = 14, className }: Props) => (
    <svg {...base(size, className)} strokeWidth={2.5 as any}>
      <polyline points="20 6 9 17 4 12" />
    </svg>
  ),
  Doc: ({ size = 40, className }: Props) => (
    <svg {...base(size, className)} strokeWidth={1.5 as any}>
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
      <polyline points="14 2 14 8 20 8" />
      <line x1="16" y1="13" x2="8" y2="13" />
      <line x1="16" y1="17" x2="8" y2="17" />
      <line x1="10" y1="9" x2="8" y2="9" />
    </svg>
  ),
  Warning: ({ size = 14, className }: Props) => (
    <svg {...base(size, className)}>
      <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
      <line x1="12" y1="9" x2="12" y2="13" />
      <line x1="12" y1="17" x2="12.01" y2="17" />
    </svg>
  ),
  Spinner: ({ size = 14, className }: Props) => (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden
         className={['jh-spin', className ?? ''].filter(Boolean).join(' ')}>
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.25" strokeWidth="2" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  ),
  Circle: ({ size = 14, className }: Props) => (
    <svg {...base(size, className)}>
      <circle cx="12" cy="12" r="9" />
    </svg>
  ),
  Close: ({ size = 14, className }: Props) => (
    <svg {...base(size, className)}>
      <line x1="18" y1="6" x2="6" y2="18" />
      <line x1="6"  y1="6" x2="18" y2="18" />
    </svg>
  ),
  Eye: ({ size = 16, className }: Props) => (
    <svg {...base(size, className)}>
      <path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  ),
  EyeOff: ({ size = 16, className }: Props) => (
    <svg {...base(size, className)}>
      <path d="M17.94 17.94A10.94 10.94 0 0 1 12 19c-7 0-11-7-11-7a19.77 19.77 0 0 1 5.06-5.94" />
      <path d="M9.9 4.24A10.5 10.5 0 0 1 12 4c7 0 11 7 11 7a19.77 19.77 0 0 1-3.17 4" />
      <path d="M14.12 14.12a3 3 0 0 1-4.24-4.24" />
      <line x1="1" y1="1" x2="23" y2="23" />
    </svg>
  ),
  ArrowUpRight: ({ size = 14, className }: Props) => (
    <svg {...base(size, className)}>
      <line x1="7" y1="17" x2="17" y2="7" />
      <polyline points="7 7 17 7 17 17" />
    </svg>
  ),
};
