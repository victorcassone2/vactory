/** A check's report shows its first paragraph, the rest on Show more (Review and PRs). */
import { describe, expect, it } from 'vitest';
import { leadParagraph } from '../src/lib/format';

describe('a report’s first paragraph', () => {
  it('is the text up to the first blank line; the rest follows', () => {
    const r = leadParagraph('Codex ran to completion and reported five findings: two P1 and three P2. Reported by Codex.\n\n**What was run:** `codex review`.\n\n**Not verified:** RSpec.');
    expect(r.lead).toBe('Codex ran to completion and reported five findings: two P1 and three P2. Reported by Codex.');
    expect(r.rest).toBe('**What was run:** `codex review`.\n\n**Not verified:** RSpec.');
  });

  it('brings the paragraph under a heading with it', () => {
    expect(leadParagraph('## Findings\n\nTwo P1.\n\nDetails.')).toEqual({ lead: '## Findings\n\nTwo P1.', rest: 'Details.' });
  });

  it('never cuts a code block in two', () => {
    const r = leadParagraph('```\nline one\n\nline two\n```\n\nAfter.');
    expect(r).toEqual({ lead: '```\nline one\n\nline two\n```', rest: 'After.' });
  });

  it('has no rest for a one-paragraph report', () => {
    expect(leadParagraph('  Passed.\n')).toEqual({ lead: 'Passed.', rest: '' });
  });
});
