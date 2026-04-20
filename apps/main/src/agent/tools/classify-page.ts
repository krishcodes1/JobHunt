import type { AgentSession } from '../session';
import { extractJson } from '../json';

export type PageKind = 'login' | 'signup' | 'verification_code' | 'application' | 'sso_only' | 'unknown';

export interface PageFields {
  email_selector?: string;
  password_selector?: string;
  confirm_password_selector?: string;
  code_selector?: string;
  submit_selector?: string;
}

export interface Classification {
  kind: PageKind;
  confidence: number;
  fields: PageFields;
}

const KNOWN_KINDS: readonly PageKind[] = ['login', 'signup', 'verification_code', 'application', 'sso_only', 'unknown'];

const SYSTEM = `Given the URL and form HTML of a web page, classify what kind of page this is. Reply with JSON only:
{
  "kind": "login" | "signup" | "verification_code" | "application" | "sso_only" | "unknown",
  "confidence": 0.0-1.0,
  "fields": {
    "email_selector": "CSS selector (optional)",
    "password_selector": "CSS selector (optional)",
    "confirm_password_selector": "CSS selector (optional)",
    "code_selector": "CSS selector (optional)",
    "submit_selector": "CSS selector"
  }
}

Guidelines:
- "login": form with email + password, NO confirm-password, submit says Sign in / Log in / similar.
- "signup": form with email + password + confirm password OR URL contains register/signup OR submit says Create / Sign up / Register.
- "verification_code": one short input (4-8 chars), often with copy like "Enter the 6-digit code" or "verification code".
- "application": a job application form — has resume upload, work history, or more than 4 non-auth fields.
- "sso_only": only SSO buttons visible (Google / Apple / Microsoft); no email+password form.
- "unknown": can't tell.

Selectors must be valid CSS selectors matching a real element on the page (prefer #id when available, else [name="..."]).

Respond with ONLY raw JSON, no code fences, no prose.`;

export async function classifyPage(
  session: AgentSession,
  params: { url: string; html: string },
): Promise<Classification> {
  const prompt = `${SYSTEM}\n\n<URL>${params.url}</URL>\n<HTML>${params.html.slice(0, 8000)}</HTML>`;
  const raw = await session.run([{ role: 'user', content: prompt }], []);
  const cleaned = extractJson(raw);

  let parsed: { kind?: unknown; confidence?: unknown; fields?: unknown } = {};
  try { parsed = JSON.parse(cleaned); } catch { /* handled below */ }

  const kind: PageKind = (typeof parsed.kind === 'string' && (KNOWN_KINDS as readonly string[]).includes(parsed.kind))
    ? (parsed.kind as PageKind)
    : 'unknown';
  const confidence = typeof parsed.confidence === 'number' ? parsed.confidence : 0;
  const fields: PageFields = (parsed.fields && typeof parsed.fields === 'object')
    ? sanitizeFields(parsed.fields as Record<string, unknown>)
    : {};

  return { kind, confidence, fields };
}

function sanitizeFields(raw: Record<string, unknown>): PageFields {
  const out: PageFields = {};
  const keys: (keyof PageFields)[] = [
    'email_selector', 'password_selector', 'confirm_password_selector', 'code_selector', 'submit_selector',
  ];
  for (const k of keys) {
    const v = raw[k];
    if (typeof v === 'string' && v.length > 0) out[k] = v;
  }
  return out;
}
