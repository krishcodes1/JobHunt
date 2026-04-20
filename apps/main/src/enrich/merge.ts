/**
 * Append-only merge of enrichment suggestions into an existing resume.
 *
 * The merger is the single owner of "how new Markdown gets stitched in." It
 * is pure — no I/O, no Claude calls, deterministic output given the same
 * inputs. Adapters produce `Suggestion`s; the UI lets the user pick which
 * ones to accept; `mergeFragment` stitches them in.
 *
 * Rules:
 * - Never remove or rewrite an existing bullet.
 * - If a `targetSection` exists (heading like `## Projects`), append
 *   selected bullets to the end of its block, before the next heading.
 * - If it doesn't exist, append a new `## <Section>` block at the end of
 *   the document (preceded by a blank line).
 * - Preserve the user's existing newline style — we only insert `\n`
 *   characters; if the base uses `\r\n` they'll see mixed endings but that
 *   matches what the editor already does on resume-import flows.
 */
import type { Suggestion, TargetSection } from './types';

export interface MergeResult {
  merged_md: string;
  /**
   * Suggestions actually applied, in order. Unknown IDs passed in
   * `acceptedIds` are silently ignored — the UI is the source of truth
   * for which suggestions exist at any given moment.
   */
  applied: Suggestion[];
}

/**
 * Find the byte range of a top-level section heading. Returns the start
 * index of the heading line and the end index (exclusive) where the section
 * ends — either at the next `## ` heading (same level) or at EOF. Returns
 * `null` if the heading doesn't exist.
 *
 * We match `## <name>` case-insensitively and allow trailing content on the
 * heading line (e.g. `## Projects (selected)` is still the Projects heading).
 */
export function findSectionRange(
  baseMd: string, section: TargetSection,
): { start: number; end: number; headingLine: string } | null {
  const lines = baseMd.split('\n');
  const needle = section.toLowerCase();

  let startLine = -1;
  let startIndex = 0;
  let offset = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    const m = /^##\s+(.+?)\s*$/.exec(line);
    if (m) {
      const name = (m[1] ?? '').toLowerCase();
      // Match on the first word so `## Projects`, `## Projects (selected)`,
      // and `## projects:` all count. Kept loose on purpose.
      const firstWord = name.split(/[\s()\-:|]/)[0] ?? '';
      if (firstWord === needle) {
        startLine = i;
        startIndex = offset;
        break;
      }
    }
    offset += line.length + 1; // +1 for the split newline
  }
  if (startLine === -1) return null;

  // Find the next `##` heading (same level or higher) after startLine; that's
  // where this section ends.
  let endLine = lines.length;
  let endOffset = baseMd.length;
  let scanOffset = startIndex + (lines[startLine]?.length ?? 0) + 1;
  for (let i = startLine + 1; i < lines.length; i++) {
    const line = lines[i] ?? '';
    if (/^##\s+\S/.test(line) || /^#\s+\S/.test(line)) {
      endLine = i;
      endOffset = scanOffset;
      break;
    }
    scanOffset += line.length + 1;
  }

  return {
    start: startIndex,
    end: endOffset,
    headingLine: lines[startLine] ?? `## ${section}`,
  };
}

/**
 * Build the full `## Section\n\n<bullets>` block for a brand-new section.
 * Used when the base resume doesn't contain the target heading yet.
 */
function formatNewSection(section: TargetSection, bullets: string[]): string {
  const body = bullets.map(b => b.trim()).filter(Boolean).join('\n');
  return `## ${section}\n\n${body}\n`;
}

/**
 * Ensure the given block ends with exactly one trailing newline. Used when
 * stitching together slices of the base Markdown that we've carved up.
 */
function ensureTrailingNewline(s: string): string {
  if (s.length === 0) return s;
  return s.endsWith('\n') ? s : s + '\n';
}

/**
 * Core merge. Applies the selected suggestions to `baseMd` and returns the
 * resulting Markdown plus which suggestions were actually used.
 *
 * Grouping logic: suggestions are grouped by `targetSection`. For each
 * group:
 *   - If the section exists in `baseMd`, append all selected bullets to the
 *     end of the existing section's body.
 *   - If not, build a fresh `## Section\n\n<bullets>` block and append it
 *     to the end of the document.
 *
 * Why group instead of applying one suggestion at a time: inserting a new
 * section for each bullet would produce many duplicate `## Projects`
 * headings if we weren't careful. Grouping makes the behavior obvious:
 * "one new section per missing heading, regardless of how many bullets
 * feed into it."
 */
export function mergeFragment(
  baseMd: string,
  suggestions: Suggestion[],
  acceptedIds: string[],
): MergeResult {
  const accepted = new Set(acceptedIds);
  const applied = suggestions.filter(s => accepted.has(s.id));

  if (applied.length === 0) {
    return { merged_md: baseMd, applied: [] };
  }

  // Group suggestions by target section, preserving order within a group.
  const groups = new Map<TargetSection, Suggestion[]>();
  for (const sug of applied) {
    const bucket = groups.get(sug.targetSection) ?? [];
    bucket.push(sug);
    groups.set(sug.targetSection, bucket);
  }

  let working = baseMd;

  for (const [section, group] of groups.entries()) {
    const bulletTexts = group.map(g => g.markdown.trim()).filter(Boolean);
    if (bulletTexts.length === 0) continue;

    const range = findSectionRange(working, section);
    if (range) {
      // Section exists — append bullets to the end of its body.
      const before = working.slice(0, range.end);
      const after = working.slice(range.end);
      const beforeNormalized = ensureTrailingNewline(before);
      const bulletBlock = bulletTexts.join('\n') + '\n';
      // Guarantee a blank line between the existing content and our new
      // bullets so the editor renders them as a distinct group.
      const joiner = beforeNormalized.endsWith('\n\n') ? '' : '\n';
      working = beforeNormalized + joiner + bulletBlock + after;
    } else {
      // Section missing — append as a new block at the end.
      const block = formatNewSection(section, bulletTexts);
      const normalized = working.length === 0 ? '' : ensureTrailingNewline(working);
      const sep = normalized.endsWith('\n\n') || normalized === '' ? '' : '\n';
      working = normalized + sep + block;
    }
  }

  return { merged_md: working, applied };
}
