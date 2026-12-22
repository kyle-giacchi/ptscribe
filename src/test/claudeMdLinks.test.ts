import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

// CLAUDE.md is loaded into every agent session, so a dead link there misleads all of them.

const ROOT = path.resolve(import.meta.dirname, '../..');

/** GitHub's heading → anchor rule. */
const slug = (heading: string) =>
  heading
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .trim()
    .replace(/\s/g, '-');

test('every relative link in CLAUDE.md resolves to a file and heading', () => {
  const source = readFileSync(path.join(ROOT, 'CLAUDE.md'), 'utf8');
  const targets = [...source.matchAll(/\]\((?!https?:)([^)\s]+)\)/g)].map((m) => m[1]);
  expect(targets.length).toBeGreaterThan(0);

  const broken = targets.filter((target) => {
    const [file, anchor] = target.split('#');
    const abs = path.join(ROOT, file || 'CLAUDE.md');
    if (!existsSync(abs)) return true;
    if (!anchor) return false;
    const headings = [...readFileSync(abs, 'utf8').matchAll(/^#{1,6} (.+)$/gm)];
    return !headings.some(([, heading]) => slug(heading) === anchor);
  });
  expect(broken).toEqual([]);
});
