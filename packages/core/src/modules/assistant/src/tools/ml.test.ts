import { beforeEach, describe, expect, it, mock } from 'bun:test';
import { testCoreConfig } from '../../../../../test/config-fixture';
import type { ServiceDeps, Services } from '../../../../services';
import type { ChatToolContext } from '../context';
import { createChatTools } from './index';
import { mlTools } from './ml';

const ml = {
  getMlMetricNames: mock(), getMlMetricSeries: mock(), getMlProjectById: mock(), getMlRunById: mock(),
  listMlImages: mock(), listMlProjects: mock(), listMlRuns: mock(),
};
const findProject = mock();
function context(hint?: ChatToolContext['hint']): ChatToolContext {
  const config = testCoreConfig({ dashboardUrl: 'https://analytics.example' });
  return {
    deps: { db: { project: { findFirst: findProject } }, config } as unknown as ServiceDeps,
    services: { ml } as unknown as Services,
    config, projectId: 'project-1', organizationId: 'org-1', userId: 'user-1', projectName: 'ML', timezone: 'UTC',
    hint, actions: {} as ChatToolContext['actions'],
  };
}
async function execute(ctx: ChatToolContext, name: keyof ReturnType<typeof mlTools>, input: unknown) {
  const tool = mlTools(ctx)[name];
  return await (tool.execute as (args: unknown, options: unknown) => Promise<unknown>)(input, { toolCallId: 'call-1', messages: [] });
}
beforeEach(() => {
  findProject.mockReset();
  findProject.mockResolvedValue({ id: 'project-1', types: ['ml'] });
  for (const fn of Object.values(ml)) fn.mockReset();
  ml.listMlProjects.mockResolvedValue([]);
  ml.listMlRuns.mockResolvedValue([]);
  ml.getMlMetricSeries.mockResolvedValue([]);
  ml.getMlRunById.mockResolvedValue({ id: 'run-1', mlProjectId: 'experiment-1', name: 'Training' });
});
describe('assistant ML tools', () => {
  it('registers all nine ML tools in the assistant graph', () => {
    const graph = createChatTools(context());
    for (const name of Object.keys(mlTools(context()))) expect(graph).toHaveProperty(name);
  });
  it('defaults a run lookup to the current page and keeps the authenticated project scope', async () => {
    const result = await execute(context({ page: 'mlRun', runId: 'run-1' }), 'get_ml_run', {});
    expect(ml.getMlRunById).toHaveBeenCalledWith({ projectId: 'project-1', id: 'run-1' });
    expect(result).toMatchObject({ dashboard_url: 'https://analytics.example/org-1/project-1/ml/projects/experiment-1/runs/run-1' });
  });
  it('resolves an experiment name without crossing the current OpenPanel project', async () => {
    ml.listMlProjects.mockResolvedValue([{ id: 'experiment-1', name: 'Iris Model' }]);
    ml.getMlProjectById.mockResolvedValue({ id: 'experiment-1', name: 'Iris Model' });
    await execute(context(), 'get_ml_project', { mlProjectName: ' iris MODEL ' });
    expect(ml.listMlProjects).toHaveBeenCalledWith('project-1');
    expect(ml.getMlProjectById).toHaveBeenCalledWith({ projectId: 'project-1', id: 'experiment-1' });
  });
  it('defaults a metric comparison to the runs from the comparison page', async () => {
    await execute(context({ page: 'mlCompare', runIds: ['run-1', 'run-2'] }), 'get_ml_metric_series', { metric: 'loss' });
    expect(ml.getMlMetricSeries).toHaveBeenCalledWith({ projectId: 'project-1', runIds: ['run-1', 'run-2'], metric: 'loss' });
  });
  it('rejects a non-ML project before reading runs', async () => {
    findProject.mockResolvedValue({ id: 'project-1', types: ['website'] });
    await expect(execute(context({ page: 'mlRun', runId: 'run-1' }), 'get_ml_run', {})).rejects.toThrow('Project is not an ML project');
    expect(ml.getMlRunById).not.toHaveBeenCalled();
  });
});
