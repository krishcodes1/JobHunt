import type { Job, PipelineState } from './types';

export type Ats = 'greenhouse' | 'lever' | 'ashby';

export interface TargetCompany {
  ats: Ats;
  slug: string;
}

export interface SearchFilters {
  include_keywords: string[];
  exclude_keywords: string[];
  location_regex: string;
  remote_ok: boolean;
  companies: TargetCompany[];
  posted_within_days: number | null;
}

export interface Search {
  id: number;
  user_id: number;
  name: string;
  filters: SearchFilters;
  created_at: number;
  last_run_at: number | null;
}

export interface SearchWithCounts extends Search {
  match_count: number;
  new_since_last_run: number;
}

export interface SearchRunSummary {
  new_matches: number;
  total_fetched: number;
  total_matched: number;
  failures: Array<{ ats: Ats; company: string; reason: string }>;
  new_match_rows: number;
  started_at: number;
  search: Search | null;
}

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
  // v10 — common job-application answers library.
  start_date_flexibility: string;
  start_date_specific: string;
  currently_employed: string;
  current_employer: string;
  notice_period: string;
  work_mode_preference: string;
  salary_min: string;
  salary_max: string;
  salary_type: string;
  travel_willingness: string;
  availability_weekends: string;
  availability_evenings: string;
  overtime_willing: string;
  has_drivers_license: string;
  languages_spoken: string;
  created_at: number;
}

export interface EnrichSuggestion {
  id: string;
  kind: 'section' | 'bullet';
  targetSection: 'Projects' | 'Experience' | 'Education' | 'Skills';
  insertionMode: 'append' | 'merge';
  markdown: string;
  sourceRef: string;
}

export interface EnrichFragment {
  suggestions: EnrichSuggestion[];
  sourceText: string;
}

interface JobHuntApi {
  ping: () => Promise<string>;
  resume: {
    get: () => Promise<{ id: number; user_id: number; base_md: string; all_skills_md: string; created_at: number } | null>;
    save: (data: { base_md: string; all_skills_md: string }) => Promise<number>;
    importFromFile: () => Promise<{ base_md: string; all_skills_md: string; filePath: string } | null>;
  };
  enrich: {
    fromGithub: (username: string, token?: string | null) => Promise<EnrichFragment>;
    merge: (args: {
      base_md: string;
      suggestions: EnrichSuggestion[];
      accepted_ids: string[];
    }) => Promise<{ merged_md: string; applied: EnrichSuggestion[] }>;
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
      Promise<SubmitOutcome>;
    updateCoverLetter: (args: { application_id: number; cover_letter_md: string }) =>
      Promise<{ ok: true }>;
  };
  applyContinue: {
    provideLogin: (args: { application_id: number; email: string; password: string; remember: boolean }) => Promise<boolean>;
    provideSignup: (args: { application_id: number; email: string; password: string }) => Promise<boolean>;
    provideCode: (args: { application_id: number; code: string }) => Promise<boolean>;
    provideValidationFix: (args: {
      application_id: number;
      fills: Array<{ selector: string; value: string; field?: ValidationProblemField }>;
    }) => Promise<SubmitOutcome>;
    cancel: (args: { application_id: number; kind: 'login' | 'signup' | 'code' | 'validation_fix' }) => Promise<boolean>;
  };
  apply: {
    onProgress: (cb: (ev: { job_id: number; stage: string; message: string } & Record<string, unknown>) => void) => () => void;
  };
  search: {
    list: () => Promise<SearchWithCounts[]>;
    create: (args: { name: string; filters: Partial<SearchFilters> }) => Promise<Search>;
    update: (args: { id: number; name?: string; filters?: Partial<SearchFilters> }) => Promise<Search>;
    delete: (id: number) => Promise<{ ok: true }>;
    run: (id: number) => Promise<SearchRunSummary>;
  };
  research: {
    forCompany: (company_name: string, bypass_cache?: boolean) => Promise<CompanyResearch>;
  };
  interviewPrep: {
    generate: (args: { job_id: number; round_type: RoundType }) => Promise<InterviewPrepDetail>;
    listByJob: (job_id: number) => Promise<InterviewPrepRow[]>;
    get: (id: number) => Promise<InterviewPrepDetail | null>;
  };
}

export interface CompanyResearch {
  slug: string;
  company_name: string;
  salary: CachedPayload<SalarySignal> | null;
  tech:   CachedPayload<TechSignal> | null;
  news:   CachedPayload<NewsSignal> | null;
  summary: CachedPayload<{ tagline: string }> | null;
}

export type CachedPayload<T> =
  | { ok: true;  data: T;        source_url: string; }
  | { ok: false; error: string;  source_url?: string; };

export interface SalarySignal {
  median?: number;
  range?: [number, number];
  currency: string;
  summary: string;
  sourceUrl: string;
}

export interface TechSignal {
  languages: string[];
  frameworks: string[];
  sourceUrl: string;
}

export interface NewsItem {
  title: string;
  url: string;
  points: number;
  date: string;
}

export interface NewsSignal {
  items: NewsItem[];
  sourceUrl: string;
}

export type RoundType = 'behavioral' | 'technical' | 'onsite';

export interface PrepQuestion {
  question: string;
  category: 'behavioral' | 'technical';
  why_relevant: string;
}

export interface PrepTalkingPoint {
  topic: string;
  evidence_from_resume: string;
  question_ids: number[];
}

export interface PrepFlashcard {
  concept: string;
  note: string;
}

export interface PrepPack {
  questions: PrepQuestion[];
  talking_points: PrepTalkingPoint[];
  questions_for_them: string[];
  flashcards: PrepFlashcard[];
}

export interface InterviewPrepRow {
  id: number;
  job_id: number;
  round_type: RoundType;
  pack_md: string;
  created_at: number;
}

export interface InterviewPrepDetail extends InterviewPrepRow {
  pack: PrepPack | null;
  fabrication_flags: string[];
  job?: import('./types').Job | null;
}

export interface ValidationProblemField {
  label: string;
  selector: string;
  errorMessage: string;
  type: 'text' | 'email' | 'tel' | 'url' | 'textarea' | 'select' | 'combobox' | 'file' | 'checkbox' | 'radio' | 'other';
  options?: string[];
  /**
   * Per-option selectors for `radio` + `combobox` fields. Index-aligned with
   * `options[]`. retrySubmit uses these to click the specific radio input, or
   * (for combobox) as a hint before falling back to text-based option lookup.
   */
  optionSelectors?: string[];
  /** For combobox only: selector that opens the listbox menu when clicked. */
  comboboxOpener?: string;
}

export interface SubmitOutcome {
  ok: true;
  outcome: string;
  status: 'success' | 'failure' | 'uncertain' | 'needs_validation_fix' | 'exhausted';
  confidence: number;
  evidence: string;
  post_submit_url?: string;
  post_submit_title?: string;
  post_submit_screenshot?: string;
  problem_fields?: ValidationProblemField[];
  retry_count?: number;
}

export interface NeedsValidationFixEvent {
  stage: 'needs_validation_fix';
  application_id: number;
  job_id: number;
  message: string;
  domain: string;
  screenshot_path: string | null;
  problem_fields: ValidationProblemField[];
  retry_count: number;
  max_retries: number;
}

declare global { interface Window { jobhunt: JobHuntApi; } }

export const api: JobHuntApi = window.jobhunt;
