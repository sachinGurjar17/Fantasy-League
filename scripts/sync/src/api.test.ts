import { describe, expect, it, vi } from 'vitest';
import { GoalApiClient, GoalApiError } from './api.js';

function response(
  data: unknown,
  pagination?: unknown,
  status = 200,
  headers?: Record<string, string>,
) {
  return new Response(JSON.stringify({ success: status < 400, data, pagination }), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

describe('GOAL API client', () => {
  it('uses Bearer auth, follows offset pagination and reads quota headers', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        response([{ id: 'one' }], { total: 2, limit: 1, offset: 0, hasMore: true }, 200, {
          'x-ratelimit-limit': '200',
          'x-ratelimit-remaining': '198',
          'x-ratelimit-reset': '1800000000',
        }),
      )
      .mockResolvedValueOnce(
        response([{ id: 'two' }], { total: 2, limit: 1, offset: 1, hasMore: false }, 200, {
          'x-ratelimit-remaining': '197',
        }),
      );
    const client = new GoalApiClient({ apiKey: 'test-key', fetchImpl, minimumDelayMs: 0 });
    const rows = await client.getAllPages<{ id: string }>('/leagues', { limit: 1 });
    expect(rows).toEqual([{ id: 'one' }, { id: 'two' }]);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const firstCall = fetchImpl.mock.calls[0];
    expect(firstCall[0].toString()).toContain('offset=0');
    expect((firstCall[1]?.headers as Record<string, string>).Authorization).toBe('Bearer test-key');
    expect(client.quota).toEqual({ dailyLimit: 200, dailyRemaining: 197, resetAt: 1800000000 });
  });

  it('does not retry a rate or plan quota error', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        response({ code: 'QUOTA_EXCEEDED' }, undefined, 429, { 'retry-after': '120' }),
      );
    const client = new GoalApiClient({ apiKey: 'test', fetchImpl, minimumDelayMs: 0 });
    await expect(client.getOne('leagues/isl')).rejects.toBeInstanceOf(GoalApiError);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('fails closed on malformed or unsuccessful responses', async () => {
    const missingData = new GoalApiClient({
      apiKey: 'test',
      fetchImpl: vi.fn<typeof fetch>().mockResolvedValue(new Response('{}', { status: 200 })),
      minimumDelayMs: 0,
    });
    await expect(missingData.getPage('leagues', {})).rejects.toThrow('expected a data array');

    const failed = new GoalApiClient({
      apiKey: 'test',
      fetchImpl: vi.fn<typeof fetch>().mockResolvedValue(response({}, undefined, 403)),
      minimumDelayMs: 0,
    });
    await expect(failed.getOne('leagues/blocked')).rejects.toThrow('HTTP 403');
  });

  it('refuses to treat a list response without pagination metadata as complete', async () => {
    const client = new GoalApiClient({
      apiKey: 'test',
      fetchImpl: vi
        .fn<typeof fetch>()
        .mockResolvedValue(new Response(JSON.stringify({ success: true, data: [{ id: 'one' }] }))),
      minimumDelayMs: 0,
    });
    await expect(client.getAllPages('leagues')).rejects.toThrow('omitted pagination metadata');
  });
});
