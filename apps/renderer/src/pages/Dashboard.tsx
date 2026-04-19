import React, { useEffect, useState } from 'react';
import { api } from '../ipc';
import { AddJobForm } from '../components/AddJobForm';
import { JobCard } from '../components/JobCard';
import type { Job } from '../types';

export function Dashboard(props: { onOpenJob: (id: number) => void }) {
  const [jobs, setJobs] = useState<Job[]>([]);
  const reload = () => api.job.list().then(setJobs).catch(e => console.error('job:list failed', e));
  useEffect(() => { reload(); }, []);
  return <div style={{ padding: 24 }}>
    <h2>Jobs</h2>
    <AddJobForm onDone={reload} />
    {jobs.map(j => <JobCard key={j.id} job={j} onOpen={props.onOpenJob} />)}
  </div>;
}
