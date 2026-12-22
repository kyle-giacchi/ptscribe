// Pages get their headers from public/_headers, Worker responses from
// withSecurityHeaders(). Two copies of one policy — fail if they drift.
import { readFileSync } from 'node:fs';
import { describe, it, expect, vi } from 'vitest';

vi.mock('./auth', () => ({ createAuth: vi.fn() }));
vi.mock('./org', () => ({ handleOrgRoute: vi.fn(), reconcileInvite: vi.fn() }));
vi.mock('./config', () => ({ handleConfigRoute: vi.fn() }));

import worker, { type Env } from './index';

describe('security headers', () => {
  it('are identical in public/_headers and the Worker', async () => {
    const lines = readFileSync('public/_headers', 'utf8').split(/\r?\n/);
    const pageHeaders = lines
      .filter((l) => l.startsWith('  '))
      .map((l) => [l.slice(2, l.indexOf(':')), l.slice(l.indexOf(':') + 1).trim()]);
    expect(pageHeaders.length).toBeGreaterThan(0);
    expect(Math.max(...lines.map((l) => l.length))).toBeLessThanOrEqual(2000);

    const env = { ASSETS: { fetch: async () => new Response('') } } as unknown as Env;
    const res = await worker.fetch(new Request('https://x.test/'), env, {} as ExecutionContext);

    for (const [name, value] of pageHeaders)
      expect([name, res.headers.get(name)]).toEqual([name, value]);
  });
});
