interface JobHuntApi {
  ping: () => Promise<string>;
  resume: {
    get: () => Promise<{ id: number; user_id: number; base_md: string; all_skills_md: string; created_at: number } | null>;
    save: (data: { base_md: string; all_skills_md: string }) => Promise<number>;
    importFromFile: () => Promise<{ base_md: string; all_skills_md: string; filePath: string } | null>;
  };
  job: {
    list: () => Promise<import('./types').Job[]>;
    apply: (url: string) => Promise<{ job_id: number; application_id: number; pdf_path: string; fabrication_flags: string[] }>;
  };
  application: {
    getByJob: (job_id: number) => Promise<any>;
    openPdf: (path: string) => Promise<string>;
  };
}

declare global { interface Window { jobhunt: JobHuntApi; } }

export const api: JobHuntApi = window.jobhunt;
