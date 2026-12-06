import {
  mapFixture,
  mapPlayer,
  mapTeam,
  type ApiCoverage,
  type ApiFixtureRecord,
  type ApiPlayerRecord,
  type ApiTeamRecord,
} from './mapping.js';

export type GoalApiEnvelope<T> = {
  success?: boolean;
  data?: T | T[];
  pagination?: { total?: number; limit?: number; offset?: number; hasMore?: boolean };
  message?: string;
  error?: unknown;
  source?: string;
};

export type QuotaState = {
  dailyLimit?: number;
  dailyRemaining?: number;
  resetAt?: number;
};

export type ApiFailure = { operation: string; message: string };

export type ImportPlan = {
  formatVersion: 2;
  provider: 'goal-api';
  scope: 'catalog' | 'details';
  createdAt: string;
  league: { id: string; name: string; country?: string; season?: string };
  season: string;
  coverage: ApiCoverage;
  teams: ApiTeamRecord[];
  players: ApiPlayerRecord[];
  fixtures: ApiFixtureRecord[];
  details: Array<{
    fixtureId: string;
    events: unknown[];
    lineups: Record<string, unknown> | null;
    teamStatistics: Record<string, unknown> | null;
    eventsAvailable: boolean;
    lineupsAvailable: boolean;
    teamStatisticsAvailable: boolean;
    playerMatchStatisticsAvailable: boolean;
    imported: boolean;
  }>;
  failures: ApiFailure[];
  quota: QuotaState;
  requestCount: number;
  estimatedRequests: number;
};

type ApiOptions = {
  apiKey: string;
  maxRequests?: number;
  fetchImpl?: typeof fetch;
  minimumDelayMs?: number;
  beforeRequest?: () => Promise<void>;
};

export class GoalApiError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'GoalApiError';
  }
}

function errorMessage(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trim()) return value;
  if (Array.isArray(value) && value.length) return value.map(String).join('; ');
  if (value && typeof value === 'object' && Object.keys(value).length) return JSON.stringify(value);
  return undefined;
}

function numericHeader(headers: Headers, name: string): number | undefined {
  const raw = headers.get(name);
  if (raw && Number.isFinite(Number(raw))) return Number(raw);
  return undefined;
}

export class GoalApiClient {
  private readonly fetchImpl: typeof fetch;
  private readonly maxRequests: number;
  private readonly minimumDelayMs: number;
  private lastRequestAt = 0;
  private requests = 0;
  readonly quota: QuotaState = {};

  constructor(private readonly options: ApiOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.maxRequests = options.maxRequests ?? 40;
    this.minimumDelayMs = options.minimumDelayMs ?? 150;
  }

  get requestCount() {
    return this.requests;
  }

  get availableRequestSlots() {
    const reported = this.quota.dailyRemaining;
    return Math.max(0, Math.min(this.maxRequests - this.requests, reported ?? this.maxRequests));
  }

  async getOne<T>(endpoint: string): Promise<T> {
    const result = await this.request<T>(endpoint);
    if (Array.isArray(result.data))
      throw new GoalApiError(`${endpoint}: expected one data object.`);
    if (result.data === undefined || result.data === null)
      throw new GoalApiError(`${endpoint}: response did not contain data.`);
    return result.data as T;
  }

  async getPage<T>(
    endpoint: string,
    params: Record<string, string | number>,
  ): Promise<{ rows: T[]; pagination?: GoalApiEnvelope<T>['pagination'] }> {
    const result = await this.request<T>(endpoint, params);
    if (!Array.isArray(result.data)) throw new GoalApiError(`${endpoint}: expected a data array.`);
    return { rows: result.data, pagination: result.pagination };
  }

  async getAllPages<T>(
    endpoint: string,
    params: Record<string, string | number> = {},
  ): Promise<T[]> {
    const rows: T[] = [];
    const limit = Number(params.limit ?? 100);
    let offset = Number(params.offset ?? 0);
    while (true) {
      const page = await this.getPage<T>(endpoint, { ...params, limit, offset });
      if (!page.pagination || typeof page.pagination.hasMore !== 'boolean')
        throw new GoalApiError(
          `${endpoint}: list response omitted pagination metadata; refusing a potentially incomplete import.`,
        );
      rows.push(...page.rows);
      const hasMore =
        page.pagination.hasMore ||
        (page.pagination.total !== undefined && offset + page.rows.length < page.pagination.total);
      if (!hasMore) break;
      if (!page.rows.length)
        throw new GoalApiError(`${endpoint}: pagination reported more rows after an empty page.`);
      const nextOffset = page.pagination?.offset;
      const nextLimit = page.pagination?.limit;
      offset = Number.isInteger(nextOffset)
        ? Number(nextOffset) + Number(nextLimit ?? limit)
        : offset + limit;
      if (page.pagination?.total !== undefined && offset >= page.pagination.total) break;
      if (rows.length > 100_000)
        throw new GoalApiError(`${endpoint}: pagination safety limit reached.`);
    }
    return rows;
  }

  private async request<T>(
    endpoint: string,
    params: Record<string, string | number> = {},
  ): Promise<GoalApiEnvelope<T>> {
    if (this.requests >= this.maxRequests)
      throw new GoalApiError(`Local per-run request budget reached (${this.maxRequests}).`);
    if (this.quota.dailyRemaining !== undefined && this.quota.dailyRemaining <= 0)
      throw new GoalApiError('GOAL API reports that the daily quota is exhausted.');
    const wait = Math.max(0, this.minimumDelayMs - (Date.now() - this.lastRequestAt));
    if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
    await this.options.beforeRequest?.();

    const url = new URL(`https://api.goal-api.com/v1/${endpoint.replace(/^\//, '')}`);
    Object.entries(params).forEach(([key, value]) => url.searchParams.set(key, String(value)));
    this.requests += 1;
    this.lastRequestAt = Date.now();
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        headers: { Authorization: `Bearer ${this.options.apiKey}` },
        signal: AbortSignal.timeout(30_000),
      });
    } catch (error) {
      throw new GoalApiError(
        `Network error on ${endpoint}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    this.captureQuota(response.headers);

    let payload: GoalApiEnvelope<T>;
    try {
      payload = (await response.json()) as GoalApiEnvelope<T>;
    } catch {
      throw new GoalApiError(`${endpoint}: API returned invalid JSON.`, response.status);
    }
    if (!response.ok || payload.success === false) {
      const reason =
        errorMessage(payload.message) ?? errorMessage(payload.error) ?? response.statusText;
      const retryAfter = response.headers.get('retry-after');
      throw new GoalApiError(
        `${endpoint}: HTTP ${response.status}: ${reason}${retryAfter ? ` (Retry-After: ${retryAfter})` : ''}. No automatic retry was sent.`,
        response.status,
      );
    }
    return payload;
  }

  private captureQuota(headers: Headers) {
    const limit = numericHeader(headers, 'x-ratelimit-limit');
    const remaining = numericHeader(headers, 'x-ratelimit-remaining');
    const reset = numericHeader(headers, 'x-ratelimit-reset');
    if (limit !== undefined) this.quota.dailyLimit = limit;
    if (remaining !== undefined) this.quota.dailyRemaining = remaining;
    if (reset !== undefined) this.quota.resetAt = reset;
  }
}

export async function discoverLeagues(client: GoalApiClient) {
  const rows = await client.getAllPages<unknown>('leagues', {
    search: 'Indian Super League',
    limit: 100,
  });
  return rows.flatMap((row) => {
    if (!row || typeof row !== 'object') return [];
    const value = row as Record<string, unknown>;
    const country =
      value.country && typeof value.country === 'object'
        ? (value.country as Record<string, unknown>)
        : {};
    const id = typeof value.id === 'string' ? value.id : '';
    const name = typeof value.name === 'string' ? value.name : '';
    if (!id || !name) return [];
    return [
      {
        id,
        apiId: typeof value.apiId === 'string' ? value.apiId : undefined,
        name,
        country:
          typeof value.countryName === 'string'
            ? value.countryName
            : typeof country.name === 'string'
              ? country.name
              : undefined,
        season:
          typeof value.season === 'string' || typeof value.season === 'number'
            ? String(value.season)
            : undefined,
        logoUrl: typeof value.logo === 'string' ? value.logo : undefined,
      },
    ];
  });
}

export function normalizeTeamRows(rows: unknown[]): ApiTeamRecord[] {
  return rows.map(mapTeam).filter((row): row is ApiTeamRecord => Boolean(row));
}

export function normalizePlayerRows(
  rows: unknown[],
  teamById: Map<string, ApiTeamRecord>,
): ApiPlayerRecord[] {
  return rows
    .map((row) => mapPlayer(row, teamById))
    .filter((row): row is ApiPlayerRecord => Boolean(row));
}

export function normalizeFixtureRows(
  rows: unknown[],
  leagueId: string,
  season: string,
): ApiFixtureRecord[] {
  return rows
    .map((row) => mapFixture(row, leagueId, season))
    .filter((row): row is ApiFixtureRecord => Boolean(row));
}

export function defaultCoverage(): ApiCoverage {
  return {
    teams: true,
    players: true,
    fixtures: true,
    events: true,
    lineups: true,
    teamStatistics: true,
    playerMatchStatistics: false,
  };
}
