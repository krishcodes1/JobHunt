export interface Job {
  id: number; user_id: number; url: string; title: string | null;
  company: string | null; jd_text: string | null; source: string; status: string; created_at: number;
}
