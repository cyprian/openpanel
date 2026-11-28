import { afterAll, beforeAll, beforeEach, describe, expect, it, mock } from 'bun:test';
import { Elysia } from 'elysia';
import { stubAppDeps } from '../../../test/http-fixtures';
import type { Services } from '../../services';

const principal = { id: 'client-1', projectId: 'project-1', organizationId: 'org-1', type: 'write' };
const ml = {
  resolveMlProject: mock(), createMlRun: mock(), getMlRunById: mock(),
  updateMlRun: mock(), logMlMetrics: mock(), persistMlImage: mock(), createMlEvaluationRow: mock(),
};
const authenticate = mock(async ({ headers }: { headers: Record<string, string | undefined> }) => {
  if (headers['openpanel-client-secret'] !== 'test-secret') {
    return { ok: false as const, message: 'Ingestion: Invalid client secret', secretVerified: false };
  }
  return { ok: true as const, client: principal, secretVerified: true };
});
const realIngestAuth = { ...(await import('../ingest/src/client-auth')) };
const realServices = { ...(await import('../../services')) };
mock.module('../ingest/src/client-auth', () => ({ ...realIngestAuth, validateIngestRequest: authenticate }));
mock.module('../../services', () => ({ ...realServices, createServices: () => ({ ml } as unknown as Services) }));
afterAll(() => {
  mock.module('../ingest/src/client-auth', () => realIngestAuth);
  mock.module('../../services', () => realServices);
});

let app: Pick<Elysia, 'handle'>;
const projectLookup = mock();
beforeAll(async () => {
  const { mlRoutes } = await import('./ml.routes');
  const { deps } = stubAppDeps();
  deps.db = { project: { findUnique: projectLookup } } as unknown as typeof deps.db;
  app = new Elysia().use(mlRoutes(deps));
});
beforeEach(() => {
  principal.type = 'write';
  authenticate.mockClear();
  projectLookup.mockReset();
  projectLookup.mockResolvedValue({ id: 'project-1', types: ['ml'] });
  for (const fn of Object.values(ml)) fn.mockReset();
  ml.resolveMlProject.mockResolvedValue({ id: 'ml-project-1' });
  ml.createMlRun.mockResolvedValue({ id: 'run-1', name: 'Run 1', status: 'running' });
  ml.getMlRunById.mockResolvedValue({ id: 'run-1', projectId: 'project-1' });
  ml.logMlMetrics.mockResolvedValue({ accepted: 1 });
});
function request(path: string, body: unknown, secret = 'test-secret') {
  return app.handle(new Request(`http://localhost${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'openpanel-client-secret': secret },
    body: JSON.stringify(body),
  }));
}

describe('ML route contracts', () => {
  it('refuses unauthenticated run creation before calling services', async () => {
    const response = await request('/ml/runs', { project: 'Experiment', name: 'Run 1' }, 'wrong-secret');
    expect(response.status).toBe(401);
    expect(ml.createMlRun).not.toHaveBeenCalled();
    expect(authenticate).toHaveBeenCalledTimes(1);
  });
  it('creates a run using the authenticated project and preserves the SDK response', async () => {
    const response = await request('/ml/runs', { project: 'Experiment', name: 'Run 1' });
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ id: 'run-1', projectId: 'project-1', mlProjectId: 'ml-project-1', name: 'Run 1', status: 'running' });
    expect(ml.resolveMlProject).toHaveBeenCalledWith({ projectId: 'project-1', name: 'Experiment', clientId: 'client-1' });
    expect(ml.createMlRun).toHaveBeenCalledWith(expect.objectContaining({ projectId: 'project-1', mlProjectId: 'ml-project-1', clientId: 'client-1', status: 'running' }));
  });
  it('prevents read clients from creating runs', async () => {
    principal.type = 'read';
    const response = await request('/ml/runs', { project: 'Experiment' });
    expect(response.status).toBe(400);
    expect(ml.createMlRun).not.toHaveBeenCalled();
  });
  it('accepts stopped as a run status', async () => {
    ml.updateMlRun.mockResolvedValue({ id: 'run-1', status: 'stopped' });
    const response = await app.handle(new Request('http://localhost/ml/runs/run-1', {
      method: 'PATCH', headers: { 'content-type': 'application/json', 'openpanel-client-secret': 'test-secret' },
      body: JSON.stringify({ status: 'stopped' }),
    }));
    expect(response.status).toBe(200);
    expect(ml.updateMlRun).toHaveBeenCalledWith(expect.objectContaining({ id: 'run-1', projectId: 'project-1', status: 'stopped' }));
  });
  it('accepts metrics for a run scoped to the authenticated project', async () => {
    const response = await request('/ml/runs/run-1/log', { metrics: { loss: 0.25 }, step: 4 });
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ accepted: 1 });
    expect(ml.getMlRunById).toHaveBeenCalledWith({ id: 'run-1', projectId: 'project-1' });
    expect(ml.logMlMetrics).toHaveBeenCalledWith(expect.objectContaining({ projectId: 'project-1', runId: 'run-1', metrics: { loss: 0.25 }, step: 4 }));
  });
  it('rejects metrics when the run does not belong to the authenticated project', async () => {
    ml.getMlRunById.mockResolvedValue(null);
    const response = await request('/ml/runs/run-2/log', { metrics: { loss: 0.25 } });
    expect(response.status).toBe(404);
    expect(ml.logMlMetrics).not.toHaveBeenCalled();
  });
});
