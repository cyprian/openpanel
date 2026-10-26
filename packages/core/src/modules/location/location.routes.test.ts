import { afterAll, beforeAll, beforeEach, describe, expect, it, mock } from 'bun:test';
import { Elysia } from 'elysia';
import { stubAppDeps } from '../../../test/http-fixtures';
import { hashClientSecret } from '../../shared/client-secret';

const getClientByIdCached = mock();
const getGeoLocation = mock();
let hits = 0;
const cacheGet = mock(async () => 'false');
const redisPipeline = {
  incr: () => redisPipeline,
  pttl: () => redisPipeline,
  exec: async () => [[null, ++hits], [null, 60_000]],
};
const redis = { get: cacheGet, pipeline: () => redisPipeline, pexpire: mock(async () => 1) };
const realRedis = { ...(await import('@openpanel/redis')) };
const realClientService = { ...(await import('../client/client.service')) };
const realGeo = { ...(await import('../../clients/geo')) };
mock.module('@openpanel/redis', () => ({ ...realRedis, getRedisCache: () => redis }));
mock.module('../client/client.service', () => ({ ...realClientService, getClientByIdCached }));
mock.module('../../clients/geo', () => ({ ...realGeo, getGeoLocation }));
afterAll(() => {
  mock.module('@openpanel/redis', () => realRedis);
  mock.module('../client/client.service', () => realClientService);
  mock.module('../../clients/geo', () => realGeo);
});

let app: Pick<Elysia, 'handle'>;
let storedSecret: string;
const projectLookup = mock();
beforeAll(async () => {
  storedSecret = await hashClientSecret(CLIENT_SECRET);
  const { locationRoutes } = await import('./location.routes');
  const { httpRateLimit } = await import('../../http/rate-limit');
  const { deps } = stubAppDeps();
  deps.db = { project: { findUnique: projectLookup } } as unknown as typeof deps.db;
  app = new Elysia().use(httpRateLimit(deps)).use(locationRoutes(deps));
});

const CLIENT_ID = '00000000-0000-0000-0000-000000000099';
const CLIENT_SECRET = 'test-secret';
const PROJECT_ID = 'project-id';
const ORGANIZATION_ID = 'organization-id';

const AUTH = {
  'openpanel-client-id': CLIENT_ID,
  'openpanel-client-secret': CLIENT_SECRET,
  'x-forwarded-for': '8.8.8.8',
};

beforeEach(() => {
  hits = 0;
  cacheGet.mockClear();
  getClientByIdCached.mockReset();
  getGeoLocation.mockReset();
  projectLookup.mockReset();
  getClientByIdCached.mockResolvedValue({
    id: CLIENT_ID, type: 'write', projectId: PROJECT_ID, organizationId: ORGANIZATION_ID,
    secret: storedSecret,
  });
  projectLookup.mockResolvedValue({ enableLocationLookup: true });
  getGeoLocation.mockResolvedValue({ country: 'US' });
});

function getLocation(headers: Record<string, string> = AUTH) {
  return app.handle(new Request('http://localhost/location', { headers }));
}

describe('GET /location', () => {
  it('returns 401 when no client id is present', async () => {
    const res = await getLocation({
      'openpanel-client-secret': CLIENT_SECRET,
    });

    expect(res.status).toBe(401);
  });

  it('returns 401 when client id is not a valid UUID', async () => {
    const res = await getLocation({
      'openpanel-client-id': 'not-a-uuid',
      'openpanel-client-secret': CLIENT_SECRET,
    });

    expect(res.status).toBe(401);
  });

  it('returns 401 when client secret is missing', async () => {
    const res = await getLocation({
      'openpanel-client-id': CLIENT_ID,
    });

    expect(res.status).toBe(401);
  });

  it('returns 403 when location lookup is not enabled for the project', async () => {
    projectLookup.mockResolvedValue({ enableLocationLookup: false });

    const res = await getLocation();

    expect(res.status).toBe(403);
    expect(getGeoLocation).not.toHaveBeenCalled();
  });

  it('returns the request country when enabled', async () => {
    getGeoLocation.mockResolvedValue({
      country: 'ES',
      city: undefined,
      region: undefined,
      latitude: undefined,
      longitude: undefined,
    });

    const res = await getLocation();

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      country: 'Spain',
      country_code: 'ES',
      is_eu: true,
    });
    expect(getGeoLocation).toHaveBeenCalledWith('8.8.8.8');
  });

  it('returns non-EU metadata for a non-EU country', async () => {
    const res = await getLocation();

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      country: 'United States',
      country_code: 'US',
      is_eu: false,
    });
  });

  it('returns null when the request country cannot be resolved', async () => {
    getGeoLocation.mockResolvedValue({
      country: undefined,
      city: undefined,
      region: undefined,
      latitude: undefined,
      longitude: undefined,
    });

    const res = await getLocation();

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      country: null,
      country_code: null,
      is_eu: false,
    });
  });
});

describe('location authentication and limits', () => {
  it('rejects an incorrect secret before reading location data', async () => {
    const response = await getLocation({ ...AUTH, 'openpanel-client-secret': 'wrong-secret' });
    expect(response.status).toBe(401);
    expect(projectLookup).not.toHaveBeenCalled();
    expect(getGeoLocation).not.toHaveBeenCalled();
  });

  it('does not treat a legacy false verification cache entry as successful authentication', async () => {
    cacheGet.mockResolvedValue('false');
    const response = await getLocation({ ...AUTH, 'openpanel-client-secret': 'wrong-secret' });
    expect(response.status).toBe(401);
    expect(getGeoLocation).not.toHaveBeenCalled();
  });

  it('still verifies a correct secret when a legacy verification entry is false', async () => {
    cacheGet.mockResolvedValue('false');
    const response = await getLocation();
    expect(response.status).toBe(200);
    expect(getGeoLocation).toHaveBeenCalledTimes(1);
  });

  it('limits a client to sixty location requests in a minute', async () => {
    for (let requestIndex = 0; requestIndex < 60; requestIndex++) {
      expect((await getLocation()).status).toBe(200);
    }
    const response = await getLocation();
    expect(response.status).toBe(429);
    expect(await response.json()).toEqual({
      statusCode: 429,
      error: 'Too Many Requests',
      message: 'You have exceeded the rate limit for this endpoint.',
    });
    expect(getGeoLocation).toHaveBeenCalledTimes(60);
  });
});
