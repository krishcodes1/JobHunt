/**
 * Flags any capitalized multi-letter token in tailoredMd that doesn't appear
 * in either baseMd or allSkillsMd. Crude but effective first line of defense.
 * Refined over time with a proper NER pass if needed.
 */
export interface FabricationReport { flagged: string[]; }

const STOPWORDS = new Set([
  'I', 'A', 'An', 'The', 'And', 'Or', 'But', 'For', 'With', 'To', 'In', 'On', 'At',
  'Of', 'By', 'As', 'Is', 'Was', 'Were', 'Be', 'Been', 'Kris', 'Experience',
  'Summary', 'Skills', 'Education', 'Projects', 'Built', 'Used', 'Led', 'Developed',
  'SUMMARY', 'SKILLS', 'EDUCATION', 'PROJECTS', 'EXPERIENCE',
]);

export function checkFabrication(
  baseMd: string, allSkillsMd: string, tailoredMd: string
): FabricationReport {
  const known = new Set<string>();
  // Match a capitalized token: leading uppercase letter, then letters/digits/`+`/`#`.
  // Excludes `.` and `-` so that `Google.` → `Google`, `Kubernetes-native` → `Kubernetes`,
  // matching the tests' expectations. Trailing punctuation and hyphenated suffixes are
  // treated as word boundaries, which keeps the tokenizer simple and stable across
  // base/skills/tailored inputs.
  const tokenize = (s: string) =>
    s.match(/\b[A-Z][A-Za-z0-9+#]{1,}/g) ?? [];

  for (const t of tokenize(baseMd)) known.add(t);
  for (const t of tokenize(allSkillsMd)) known.add(t);

  const flagged: string[] = [];
  const seenFlag = new Set<string>();
  for (const t of tokenize(tailoredMd)) {
    if (STOPWORDS.has(t)) continue;
    if (known.has(t)) continue;
    if (seenFlag.has(t)) continue;
    seenFlag.add(t);
    flagged.push(t);
  }
  return { flagged };
}
