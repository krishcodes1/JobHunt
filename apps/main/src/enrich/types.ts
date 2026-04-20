/**
 * Shared shapes for the enrichment pipeline.
 *
 * An enrichment adapter is a "dumb producer" — it fetches raw content from a
 * third-party source and, via Claude, turns it into a `MarkdownFragment`. The
 * fragment is a set of `Suggestion`s the user can toggle on/off in a preview
 * UI before anything is merged into their resume. Merging itself lives in
 * `merge.ts`, so adapters never mutate the user's Markdown.
 *
 * v1 scope: GitHub only. LinkedIn + portfolio are deferred (see spec).
 */

/**
 * Which existing resume section a suggestion wants to land under. Keep the
 * union tight — the merger decides what to do with unknown targets (append
 * as a new section) but adapters should stick to these.
 */
export type TargetSection = 'Projects' | 'Experience' | 'Education' | 'Skills';

/**
 * Append: this suggestion creates a new top-level section if one doesn't
 * already exist. The first suggestion for a given target should be `append`.
 * Merge: append this suggestion's Markdown as a bullet (or sub-entry) under
 * an already-existing section of the same name. All subsequent suggestions
 * for the same target should use `merge`.
 */
export type InsertionMode = 'append' | 'merge';

export interface Suggestion {
  /** Stable per-run; used by the preview UI to track toggle state. */
  id: string;
  kind: 'section' | 'bullet';
  targetSection: TargetSection;
  insertionMode: InsertionMode;
  /** The Markdown snippet to merge (either a full `## Section` block, or a `- bullet`). */
  markdown: string;
  /** Human-readable provenance ("GitHub: owner/repo"). Rendered in the UI. */
  sourceRef: string;
}

/**
 * The payload a renderer-side preview component consumes. Kept flat so the
 * IPC bridge can shuttle it through `contextBridge` without any class
 * instances or functions.
 */
export interface MarkdownFragment {
  suggestions: Suggestion[];
  /**
   * Everything the adapter used to generate the suggestions, joined into a
   * single string. The fabrication guard uses this as "basis" — any
   * capitalized term that appears in neither the basis nor the current
   * resume gets flagged.
   */
  sourceText: string;
}

/**
 * The shape `https://api.github.com/users/<login>/repos` returns. We only
 * capture the fields we actually consume; GitHub's real response has ~80
 * more. Declared loosely so recorded fixtures don't need every field.
 */
export interface GitHubRepoApi {
  name: string;
  full_name: string;
  description: string | null;
  html_url: string;
  fork: boolean;
  archived: boolean;
  private: boolean;
  language: string | null;
  stargazers_count: number;
  topics?: string[];
  owner: { login: string };
}

/**
 * What `github.ts#fetchUserRepos` returns after filtering + README hydration.
 * Designed to be easy to test and to feed `summarize-repo.ts`.
 */
export interface GitHubRepoSummary {
  owner: string;
  name: string;
  full_name: string;
  url: string;
  description: string;
  language: string;
  topics: string[];
  stars: number;
  /** Decoded README text, truncated to 5 KB. Empty string if no README. */
  readme: string;
}
