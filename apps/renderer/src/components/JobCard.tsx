import React from 'react';
import type { Job } from '../types';

export function JobCard(props: { job: Job; onOpen: (id: number) => void }) {
  const j = props.job;
  return <div onClick={() => props.onOpen(j.id)}
    style={{ border: '1px solid #ddd', padding: 12, borderRadius: 6, marginBottom: 8, cursor: 'pointer' }}>
    <div style={{ fontWeight: 600 }}>{j.title ?? '(extracting…)'}</div>
    <div style={{ color: '#666' }}>{j.company ?? ''}</div>
    <div style={{ fontSize: 12, color: '#999' }}>{j.status}</div>
  </div>;
}
