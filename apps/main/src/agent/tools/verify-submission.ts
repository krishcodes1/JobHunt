import type { AgentSession } from '../session';
import { extractJson } from '../json';

export type SubmissionStatus = 'success' | 'failure' | 'uncertain';

export interface VerifySubmissionInput {
  url: string;
  title: string;
  pageText: string;
}

export interface VerifySubmissionOutput {
  status: SubmissionStatus;
  confidence: number;
  evidence: string;
}

const KNOWN: readonly SubmissionStatus[] = ['success', 'failure', 'uncertain'];

const SYSTEM = `You are verifying whether a job application was successfully submitted. You see the URL, page title, and up to a few kilobytes of visible text from the post-submit page.

Classify the submission status as one of:
- "success": the page confirms the application was received. Strong signals include: "Thank you for applying", "Your application has been submitted", "We received your application", a confirmation number, navigation to a URL containing /confirmation / /thank-you / /success / /submitted / /application-received.
- "failure": the page shows validation errors, a sign-in prompt, or the form is still visible with fields highlighted. Signals: "Please correct the following", "This field is required", "Sign in to continue", error banners, red text indicating missing fields.
- "uncertain": no strong signal either way. Generic page, redirect to site homepage, blank modal, unchanged URL with no visible confirmation or error.

Respond with ONLY raw JSON, no code fences, no prose:
{
  "status": "success" | "failure" | "uncertain",
  "confidence": 0.0-1.0,
  "evidence": "one short sentence explaining the decisive signal"
}`;

export async function verifySubmission(
  session: AgentSession,
  input: VerifySubmissionInput,
): Promise<VerifySubmissionOutput> {
  const prompt = [
    SYSTEM,
    '',
    '<URL>', input.url, '</URL>',
    '<TITLE>', input.title, '</TITLE>',
    '<PAGE_TEXT>',
    input.pageText.slice(0, 4000),
    '</PAGE_TEXT>',
  ].join('\n');

  const raw = await session.run([{ role: 'user', content: prompt }], []);
  const cleaned = extractJson(raw);

  let parsed: { status?: unknown; confidence?: unknown; evidence?: unknown } = {};
  try { parsed = JSON.parse(cleaned); } catch { /* fallthrough */ }

  const status: SubmissionStatus =
    typeof parsed.status === 'string' && (KNOWN as readonly string[]).includes(parsed.status)
      ? (parsed.status as SubmissionStatus)
      : 'uncertain';

  const confidence = typeof parsed.confidence === 'number'
    && parsed.confidence >= 0 && parsed.confidence <= 1
    ? parsed.confidence
    : 0;

  const evidence = typeof parsed.evidence === 'string' && parsed.evidence.length > 0
    ? parsed.evidence
    : 'No clear signal in the response';

  return { status, confidence, evidence };
}
