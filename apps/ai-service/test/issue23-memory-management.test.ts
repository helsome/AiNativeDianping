import { Mem0Adapter } from '@dianping/ai-core';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';

import { registerMemoryManagementRoutes } from '../src/memory-management.js';

const path = '/api/v1/ai/memories';
const owner = { authorization: 'Bearer owner' };
const other = { authorization: 'Bearer other' };

function appFor(memory?: Mem0Adapter): Hono {
  const app = new Hono();
  registerMemoryManagementRoutes(app, {
    memory,
    async authenticate(c) {
      switch (c.req.header('authorization')) {
        case owner.authorization:
          return '42';
        case other.authorization:
          return '43';
        default:
          throw new Error('unauthenticated');
      }
    },
    errorResponse: () => new Response(null, { status: 401 }),
  });
  return app;
}

describe('memory management HTTP routes', () => {
  it('shows pending and confirmed memories only to their owner, then removes them from recall on deletion', async () => {
    const adapter = new Mem0Adapter();
    const { record } = await adapter.stageCandidate(
      '42',
      {
        factKey: 'peanut allergy',
        content: 'I am allergic to peanuts',
        tags: ['allergy'],
        confidence: 0.99,
      },
      { provenanceRunId: 'test-run' },
    );
    const app = appFor(adapter);

    expect((await app.request(path)).status).toBe(401);
    const pending = await app.request(path, { headers: owner });
    expect(pending.headers.get('cache-control')).toBe('no-store');
    expect(await pending.json()).toMatchObject({
      memories: [
        {
          id: record.id,
          factKey: 'peanut allergy',
          state: 'in_flight',
          locked: false,
        },
      ],
    });
    expect(
      await (
        await app.request(path, {
          headers: { ...other, 'x-dianping-user-id': '42' },
        })
      ).json(),
    ).toEqual({ memories: [] });

    const ownedPath = `${path}/${record.id}`;
    const wrongUser = await app.request(`${ownedPath}/confirm`, {
      method: 'POST',
      headers: other,
    });
    expect(wrongUser.status).toBe(404);
    expect(
      (await app.request(ownedPath, { method: 'DELETE', headers: other }))
        .status,
    ).toBe(404);
    expect(await adapter.recall('42', 'peanuts', 5)).toEqual([]);

    const confirmation = await app.request(`${ownedPath}/confirm`, {
      method: 'POST',
      headers: owner,
    });
    expect(confirmation.status).toBe(200);
    expect(await confirmation.json()).toMatchObject({
      memory: { id: record.id, state: 'confirmed', locked: true },
    });
    expect(await adapter.recall('42', 'peanuts', 5)).toHaveLength(1);

    const deletion = await app.request(ownedPath, {
      method: 'DELETE',
      headers: owner,
    });
    expect(deletion.status).toBe(204);
    expect(deletion.headers.get('cache-control')).toBe('no-store');
    expect(
      (await app.request(ownedPath, { method: 'DELETE', headers: owner }))
        .status,
    ).toBe(204);
    expect(await (await app.request(path, { headers: owner })).json()).toEqual({
      memories: [],
    });
    expect(await adapter.recall('42', 'peanuts', 5)).toEqual([]);
    expect(
      (
        await app.request(`${ownedPath}/confirm`, {
          method: 'POST',
          headers: owner,
        })
      ).status,
    ).toBe(404);
  });

  it('authenticates before checking availability and returns 404 for invalid memory IDs', async () => {
    expect((await appFor().request(path)).status).toBe(401);
    expect((await appFor().request(path, { headers: owner })).status).toBe(503);
    expect(
      (
        await appFor(new Mem0Adapter()).request(`${path}/invalid`, {
          method: 'DELETE',
          headers: owner,
        })
      ).status,
    ).toBe(404);
  });
});
