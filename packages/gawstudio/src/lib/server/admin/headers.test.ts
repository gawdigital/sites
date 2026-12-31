import { describe, expect, test } from 'bun:test';

import { adminHeaders } from './headers.ts';

const answer = async (path: string, status = 200) =>
  adminHeaders({ event: { url: new URL(path, 'https://studio.example') }, resolve: async () => new Response('', { status }) } as never);

describe('the hook on what is answered', () => {
  test('lets nobody keep, index or frame what the admin answers, a refusal included', async () => {
    for (const [path, status] of [['/admin', 200], ['/admin?edit=libor', 403], ['/admin/', 500], ['/admin/__data.json', 200], ['/%61dmin', 200], ['/adm%69n/', 403]] as const) {
      const { headers } = await answer(path, status);
      expect([path, headers.get('cache-control'), headers.get('x-robots-tag'), headers.get('content-security-policy')]).toEqual([path, 'no-store', 'noindex', "frame-ancestors 'none'"]);
    }
  });

  test('leaves every other page alone', async () => {
    for (const path of ['/', '/mix/order', '/administration', '/de/admin', '/%2561dmin', '/%zz']) expect((await answer(path)).headers.get('cache-control')).toBeNull();
  });
});
