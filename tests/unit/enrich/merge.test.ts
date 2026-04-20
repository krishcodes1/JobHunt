import { describe, it, expect } from 'vitest';
import { findSectionRange, mergeFragment } from '../../../apps/main/src/enrich/merge';
import type { Suggestion } from '../../../apps/main/src/enrich/types';

function bullet(id: string, text: string, target: 'Projects' | 'Experience' | 'Skills' = 'Projects', mode: 'append' | 'merge' = 'merge'): Suggestion {
  return {
    id,
    kind: 'bullet',
    targetSection: target,
    insertionMode: mode,
    markdown: text,
    sourceRef: `Source: ${id}`,
  };
}

describe('findSectionRange', () => {
  it('returns null when the heading is absent', () => {
    expect(findSectionRange('# Kris\n\nSome text.\n', 'Projects')).toBeNull();
  });

  it('locates an existing section and ends at the next top-level heading', () => {
    const md = '# Kris\n\n## Projects\n\n- Old bullet\n\n## Education\n- NYIT\n';
    const range = findSectionRange(md, 'Projects');
    expect(range).not.toBeNull();
    expect(md.slice(range!.start, range!.end)).toContain('## Projects');
    expect(md.slice(range!.start, range!.end)).toContain('Old bullet');
    expect(md.slice(range!.start, range!.end)).not.toContain('Education');
  });

  it('matches heading with trailing content ("## Projects (selected)")', () => {
    const md = '## Projects (selected)\n- A\n';
    const range = findSectionRange(md, 'Projects');
    expect(range).not.toBeNull();
  });

  it('is case-insensitive on the section name', () => {
    const md = '## projects\n- A\n';
    const range = findSectionRange(md, 'Projects');
    expect(range).not.toBeNull();
  });
});

describe('mergeFragment — append-when-section-missing', () => {
  it('appends a new ## Projects section when base has none', () => {
    const base = '# Kris\n\n## Experience\n\n- Worked at Acme\n';
    const sug = bullet('a', '- Built a scheduler in Python', 'Projects', 'append');
    const { merged_md, applied } = mergeFragment(base, [sug], ['a']);
    expect(applied).toEqual([sug]);
    expect(merged_md).toContain('## Projects');
    expect(merged_md).toContain('- Built a scheduler in Python');
    // The existing experience section is not clobbered.
    expect(merged_md).toContain('- Worked at Acme');
    // The new section comes AFTER the existing content.
    expect(merged_md.indexOf('## Projects')).toBeGreaterThan(merged_md.indexOf('## Experience'));
  });

  it('groups multiple suggestions under a single new section (no duplicate headings)', () => {
    const base = '# Kris\n';
    const sugs = [
      bullet('a', '- A', 'Projects', 'append'),
      bullet('b', '- B', 'Projects', 'merge'),
      bullet('c', '- C', 'Projects', 'merge'),
    ];
    const { merged_md } = mergeFragment(base, sugs, ['a', 'b', 'c']);
    // Only one `## Projects` heading should appear.
    const headingCount = (merged_md.match(/^## Projects/gm) ?? []).length;
    expect(headingCount).toBe(1);
    expect(merged_md).toContain('- A');
    expect(merged_md).toContain('- B');
    expect(merged_md).toContain('- C');
  });

  it('returns the base unchanged when no suggestions are accepted', () => {
    const base = '# Kris\n';
    const sug = bullet('a', '- A', 'Projects', 'append');
    const { merged_md, applied } = mergeFragment(base, [sug], []);
    expect(merged_md).toBe(base);
    expect(applied).toEqual([]);
  });
});

describe('mergeFragment — merge-when-section-exists', () => {
  it('appends bullets to the end of an existing section without removing old content', () => {
    const base = '# Kris\n\n## Projects\n\n- Old bullet\n';
    const sug = bullet('a', '- New bullet', 'Projects', 'merge');
    const { merged_md } = mergeFragment(base, [sug], ['a']);
    expect(merged_md).toContain('- Old bullet');
    expect(merged_md).toContain('- New bullet');
    // New bullet comes after old.
    expect(merged_md.indexOf('- New bullet')).toBeGreaterThan(merged_md.indexOf('- Old bullet'));
    // Still only one `## Projects` heading.
    expect((merged_md.match(/^## Projects/gm) ?? []).length).toBe(1);
  });

  it('inserts new bullets BEFORE the next heading, keeping the next section intact', () => {
    const base = '# Kris\n\n## Projects\n\n- Old bullet\n\n## Education\n- NYIT\n';
    const sug = bullet('a', '- New bullet', 'Projects', 'merge');
    const { merged_md } = mergeFragment(base, [sug], ['a']);
    // New bullet between Projects section and Education section.
    const idxNew = merged_md.indexOf('- New bullet');
    const idxEdu = merged_md.indexOf('## Education');
    expect(idxNew).toBeLessThan(idxEdu);
    expect(idxNew).toBeGreaterThan(merged_md.indexOf('- Old bullet'));
    expect(merged_md).toContain('- NYIT'); // education preserved
  });

  it('routes different target sections to their respective blocks', () => {
    const base = '# Kris\n\n## Projects\n- A\n\n## Skills\n- Python\n';
    const sugs = [
      bullet('p', '- NewProject', 'Projects', 'merge'),
      bullet('s', '- NewSkill', 'Skills', 'merge'),
    ];
    const { merged_md } = mergeFragment(base, sugs, ['p', 's']);
    expect(merged_md).toContain('- A');
    expect(merged_md).toContain('- NewProject');
    expect(merged_md).toContain('- Python');
    expect(merged_md).toContain('- NewSkill');
    // NewProject before Skills section, NewSkill after.
    expect(merged_md.indexOf('- NewProject')).toBeLessThan(merged_md.indexOf('## Skills'));
    expect(merged_md.indexOf('- NewSkill')).toBeGreaterThan(merged_md.indexOf('## Skills'));
  });

  it('silently ignores unknown accepted IDs', () => {
    const base = '# Kris\n';
    const sug = bullet('a', '- A', 'Projects', 'append');
    const { merged_md, applied } = mergeFragment(base, [sug], ['a', 'does-not-exist']);
    expect(merged_md).toContain('- A');
    expect(applied).toHaveLength(1);
  });
});
