import type { Job, PipelineState } from './types';

export interface UserProfile {
  id: number;
  name: string;
  email: string;
  phone: string;
  location: string;
  linkedin_url: string;
  github_url: string;
  portfolio_url: string;
  work_auth_status: string;
  needs_sponsorship: string;
  preferred_start: string;
  willing_to_relocate: string;
  pronouns: string;
  over_18: string;
  felony_conviction: string;
  background_check_consent: string;
  drug_test_consent: string;
  highest_education: string;
  desired_salary: string;
  years_experience: string;
  how_heard: string;
  created_at: number;
}

interface JobHuntApi {
  ping: () => Promise<string>;
  resume: {
    get: () => Promise<{ id: number; user_id: number; base_md: string; all_skills_md: string; created_at: number } | null>;
    save: (data: { base_md: string; all_skills_md: string }) => Promise<number>;
    importFromFile: () => Promise<{ base_md: string; all_skills_md: string; filePath: string } | null>;
  };
  profile: {
    get: () => Promise<UserProfile | null>;
    save: (patch: Partial<UserProfile>) => Promise<UserProfile | null>;
  };
  job: {
    list: () => Promise<Job[]>;
    apply: (url: string) => Promise<{ job_id: number; application_id: number; pdf_path: string; fabrication_flags: string[] }>;
    updatePipeline: (args: { job_id: number; state: PipelineState; notes: string }) => Promise<Job | null>;
  };
  application: {
    getByJob: (job_id: number) => Promise<any>;
    openPdf: (path: string) => Promise<string>;
    submit: (application_id: number, manual_fills?: Array<{ selector: string; value: string }>) =>
      Promise<{ ok: true; outcome: string }>;
  };
  applyContinue: {
    provideLogin: (args: { application_id: number; email: string; password: string; remember: boolean }) => Promise<boolean>;
    provideSignup: (args: { application_id: number; email: string; password: string }) => Promise<boolean>;
    provideCode: (args: { application_id: number; code: string }) => Promise<boolean>;
    cancel: (args: { application_id: number; kind: 'login' | 'signup' | 'code' }) => Promise<boolean>;
  };
  apply: {
    onProgress: (cb: (ev: { job_id: number; stage: string; message: string } & Record<string, unknown>) => void) => () => void;
  };
}

declare global { interface Window { jobhunt: JobHuntApi; } }

export const api: JobHuntApi = window.jobhunt;
