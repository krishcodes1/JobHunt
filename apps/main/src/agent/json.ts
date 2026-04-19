/**
 * Shared helper: strip common wrappers Claude adds around raw JSON responses.
 * Handles ```json ... ``` fences, plain ``` ... ``` fences, and leading/trailing
 * prose like "Here is the JSON: {...} Hope that helps!".
 */
export function extractJson(raw: string): string {
  let text = raw.trim();

  if (text.startsWith('```')) {
    text = text.replace(/^```(?:[a-zA-Z0-9_-]+)?\r?\n?/, '');
  }
  if (text.endsWith('```')) {
    text = text.replace(/\r?\n?```\s*$/, '');
  }

  const firstBrace = text.indexOf('{');
  const lastBrace = text.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    text = text.slice(firstBrace, lastBrace + 1);
  }

  return text.trim();
}
