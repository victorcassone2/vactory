/**
 * Fixes in Review (docs/plans/review-fixes.md). F4: a check's fixes are only what the last valid `fixes` block
 * of its reply says. The message the chosen fixes go in, as the page first shows it.
 */
import { describe, expect, it } from 'vitest';
import { fixMessage, parseFixes, withoutFixes } from '../shared/fixes';

const block = (body: unknown) => `\`\`\`fixes\n${typeof body === 'string' ? body : JSON.stringify(body)}\n\`\`\``;

describe('parseFixes (F4)', () => {
  it('reads the last block only, and nothing when it is missing or not a JSON array', () => {
    expect(parseFixes('A report with no block.')).toBeNull();
    expect(parseFixes(block('{not json'))).toBeNull();
    expect(parseFixes(block({ problem: 'x' }))).toBeNull();
    expect(parseFixes(block([]))).toEqual([]);
    expect(parseFixes(`${block([{ problem: 'old' }])}\nthen, after more work:\n${block([{ problem: 'new' }])}`)).toEqual([{ problem: 'new' }]);
  });

  it('keeps what an entry says, leaves out entries without a problem, and bounds what it keeps', () => {
    const fixes = parseFixes(
      block([
        { path: './src/a.ts', line: 3, severity: 'blocker-of-all-blockers-ever', problem: ' Wrong. ', fix: 'Right.', details: 'Because.' },
        { path: 'b.ts', line: 0, problem: 'No line.' },
        { line: 9, problem: 'A line with no file.' },
        { problem: '' },
        'text',
        null,
        { problem: 'x'.repeat(9000) },
      ]),
    )!;
    expect(fixes.slice(0, 3)).toEqual([
      { path: 'src/a.ts', line: 3, severity: 'blocker-of-all-block', problem: 'Wrong.', fix: 'Right.', details: 'Because.' },
      { path: 'b.ts', problem: 'No line.' },
      { problem: 'A line with no file.' },
    ]);
    expect(fixes[3].problem).toHaveLength(8001);
    expect(parseFixes(block(Array.from({ length: 80 }, (_, i) => ({ problem: `p${i}` }))))).toHaveLength(50);
  });

  it('withoutFixes leaves the report to read', () => {
    expect(withoutFixes(`Report.\n\nVerdict: found issues\n\n${block([{ problem: 'x' }])}`)).toBe('Report.\n\nVerdict: found issues');
  });
});

describe('fixMessage', () => {
  const worktree = { kind: 'worktree' as const, name: 'w', path: '/w', baseRef: 'origin/main' };
  const chosen = [
    { from: '/run-specs', severity: 'major', path: 'src/a.ts', line: 3, problem: 'Wrong.\nTwice.', fix: 'Right.', comment: 'Keep it small.' },
    { from: 'my review note', problem: 'Name it `roundLine`.' },
  ];

  it('puts the notes first, then each choice with where it is, where it came from, the fix and the comment', () => {
    expect(fixMessage({ item: { checkout: worktree, ticket: { id: 't', identifier: 'ENG-1' } }, notes: '  Do these first. ', chosen })).toBe(`Do these first.

Please fix these in this work (ENG-1). I chose them in Review, from its checks and my own review; my comments are under each.

1. major · src/a.ts:3 · from /run-specs
   Wrong.
   Twice.
   Fix: Right.
   My comment: Keep it small.

2. from my review note
   Name it \`roundLine\`.

When you are done, say what you changed for each point, and what you verified and how.`);
  });

  it('asks to switch to the work’s branch only for work in the project’s folder', () => {
    expect(fixMessage({ item: { checkout: worktree }, notes: '', chosen })).not.toContain('git switch');
    const folder = fixMessage({ item: { checkout: { kind: 'main', branch: 'me/eng-1' } }, notes: '', chosen });
    expect(folder).toContain('git switch me/eng-1');
    expect(folder.startsWith('Please fix these in this work.')).toBe(true);
  });
});
