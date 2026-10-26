import { afterAll, beforeAll, beforeEach, describe, expect, it, mock } from 'bun:test';
import type { ServiceDeps, Services } from '../../services';

const mocks = {
  bulkAdd: mock(),
  createEvent: mock(),
  checkNotificationRulesForEvent: mock(),
  db: {
    mlProject: {
      findMany: mock(),
      findFirstOrThrow: mock(),
      update: mock(),
    },
    mlRun: {
      create: mock(),
      findFirst: mock(),
      update: mock(),
    },
    mlImage: {
      groupBy: mock(),
    },
  },
};


const ML_RUN_ERROR_EVENT = 'ml_run_error';
const ML_RUN_KEY_METRIC_IMPROVED_EVENT = 'ml_run_key_metric_improved';
const ML_RUN_STARTED_EVENT = 'ml_run_started';
const realNotificationDispatch = { ...(await import('../notification/src/notification-dispatch')) };
mock.module('../notification/src/notification-dispatch', () => ({
  ...realNotificationDispatch,
  checkNotificationRulesForEvent: mocks.checkNotificationRulesForEvent,
}));
afterAll(() => {
  mock.module('../notification/src/notification-dispatch', () => realNotificationDispatch);
});
const deps = {
  db: mocks.db,
  ch: {},
  config: {},
  buffers: { mlMetric: { bulkAdd: mocks.bulkAdd } },
} as unknown as ServiceDeps;
const services = { event: { create: mocks.createEvent } } as unknown as Services;
let ml: ReturnType<typeof import('./ml.service').createMlService>;
beforeAll(async () => {
  const { createMlService } = await import('./ml.service');
  ml = createMlService(deps, () => services);
});
beforeEach(() => {
  for (const fn of [mocks.bulkAdd, mocks.createEvent, mocks.checkNotificationRulesForEvent,
    ...Object.values(mocks.db).flatMap((model) => Object.values(model))]) {
    fn.mockReset();
  }
});

describe('listMlProjects storage', () => {
  it('attaches local image totals to the correct project and defaults empty projects to zero', async () => {
    mocks.db.mlProject.findMany.mockResolvedValue([
      { id: 'ml-a', name: 'A' },
      { id: 'ml-b', name: 'B' },
      { id: 'ml-c', name: 'C' },
    ]);
    mocks.db.mlImage.groupBy.mockResolvedValue([
      { mlProjectId: 'ml-b', _sum: { sizeBytes: 3_500_000_000 } },
      { mlProjectId: 'ml-a', _sum: { sizeBytes: 125 } },
    ]);

    expect<unknown>(await ml.listMlProjects('project-id')).toEqual([
      { id: 'ml-a', name: 'A', storageBytes: 125 },
      { id: 'ml-b', name: 'B', storageBytes: 3_500_000_000 },
      { id: 'ml-c', name: 'C', storageBytes: 0 },
    ]);
    expect(mocks.db.mlImage.groupBy).toHaveBeenCalledWith({
      by: ['mlProjectId'],
      where: {
        projectId: 'project-id',
        mlProjectId: { in: ['ml-a', 'ml-b', 'ml-c'] },
        storageProvider: 'local',
      },
      _sum: { sizeBytes: true },
    });
  });

  it('skips storage aggregation when there are no visible projects', async () => {
    mocks.db.mlProject.findMany.mockResolvedValue([]);
    expect<unknown>(await ml.listMlProjects('project-id')).toEqual([]);
    expect(mocks.db.mlImage.groupBy).not.toHaveBeenCalled();
  });
});

describe('isKeyMetricsOnlyMlRunUpdate', () => {
  it('detects key metric-only updates', () => {
    expect(
      ml.isKeyMetricsOnlyMlRunUpdate({
        id: 'run-id',
        projectId: 'project-id',
        keyMetrics: ['loss', 'accuracy'],
      })
    ).toBe(true);
  });

  it('treats real run edits as updated run data', () => {
    expect(
      ml.isKeyMetricsOnlyMlRunUpdate({
        id: 'run-id',
        projectId: 'project-id',
        keyMetrics: ['loss'],
        status: 'running',
      })
    ).toBe(false);
    expect(
      ml.isKeyMetricsOnlyMlRunUpdate({
        id: 'run-id',
        projectId: 'project-id',
        name: 'Experiment 1',
      })
    ).toBe(false);
  });
});

describe('getMlKeyMetricNamesFromRunColumns', () => {
  it('extracts metric columns and ignores standard columns', () => {
    expect(
      ml.getMlKeyMetricNamesFromRunColumns([
        'apiSource',
        'metric:loss',
        'accuracy',
        'tags',
        'metric:loss',
      ])
    ).toEqual(['loss', 'accuracy']);
  });
});

describe('getMlRunColumnsWithKeyMetrics', () => {
  it('preserves standard columns and replaces metric columns', () => {
    expect(
      ml.getMlRunColumnsWithKeyMetrics(
        ['tags', 'metric:loss', 'accuracy', 'apiSource'],
        ['loss', 'dice', 'loss']
      )
    ).toEqual(['tags', 'apiSource', 'metric:loss', 'metric:dice']);
  });
});

describe('getMlRunColumnsWithAddedKeyMetrics', () => {
  it('adds new key metric columns without removing existing columns', () => {
    expect(
      ml.getMlRunColumnsWithAddedKeyMetrics(
        ['tags', 'metric:loss', 'apiSource'],
        ['loss', 'accuracy', 'dice']
      )
    ).toEqual([
      'tags',
      'metric:loss',
      'apiSource',
      'metric:accuracy',
      'metric:dice',
    ]);
  });
});

describe('getMlRunTags', () => {
  it('uses explicit run tags when present', () => {
    expect(ml.getMlRunTags(['manual'], { tags: ['sdk'] })).toEqual(['manual']);
  });

  it('falls back to tags embedded in SDK metadata', () => {
    expect(ml.getMlRunTags(undefined, { tags: ['baseline', 'mobile'] })).toEqual([
      'baseline',
      'mobile',
    ]);
  });

  it('ignores invalid metadata tags', () => {
    expect(
      ml.getMlRunTagsFromMetadata({ tags: ['baseline', '', 123, null] })
    ).toEqual(['baseline']);
  });
});

describe('getMlMetricDirectionsFromMetadata', () => {
  it('normalizes explicit metric direction metadata', () => {
    expect(
      ml.getMlMetricDirectionsFromMetadata({
        metricDirections: {
          loss: 'down',
          psnr: 'up',
          ignored: 'sideways',
        },
      })
    ).toEqual({
      loss: 'down',
      psnr: 'up',
    });
  });

  it('accepts snake case metadata from local SDK state', () => {
    expect(
      ml.getMlMetricDirectionsFromMetadata({
        metric_directions: {
          lpips: 'lower',
          ssim: 'higher',
        },
      })
    ).toEqual({
      lpips: 'down',
      ssim: 'up',
    });
  });
});

describe('ML metric improvement detection', () => {
  it('treats loss-like metrics as lower-is-better', () => {
    expect(ml.getMlMetricImprovementDirection('val_loss')).toBe('lower');
    expect(
      ml.hasMlMetricImproved({
        metric: 'val_loss',
        previousValue: 0.42,
        value: 0.31,
      })
    ).toBe(true);
  });

  it('treats other metrics as higher-is-better', () => {
    expect(ml.getMlMetricImprovementDirection('accuracy')).toBe('higher');
    expect(
      ml.hasMlMetricImproved({
        metric: 'accuracy',
        previousValue: 0.91,
        value: 0.93,
      })
    ).toBe(true);
  });

  it('uses explicit metric directions over name-based defaults', () => {
    expect(
      ml.getMlMetricImprovementDirection('val_loss', {
        val_loss: 'up',
      })
    ).toBe('higher');
    expect(
      ml.hasMlMetricImproved({
        metric: 'lpips',
        previousValue: 0.3,
        value: 0.2,
        metricDirections: {
          lpips: 'down',
        },
      })
    ).toBe(true);
  });
});

describe('logMlMetrics', () => {
  it('emits an event when a logged key metric improves', async () => {
    const createdAt = new Date('2026-07-02T10:00:00.000Z');
    mocks.db.mlRun.findFirst.mockResolvedValue({
      id: 'run-id',
      mlProjectId: 'ml-project-id',
      name: 'Run 1',
      keyMetrics: ['loss', 'accuracy'],
      metadata: {},
      summary: {
        loss: 0.5,
        accuracy: 0.9,
      },
      status: 'running',
      startedAt: createdAt,
      mlProject: {
        name: 'Compression',
      },
    });
    mocks.db.mlRun.update.mockResolvedValue({});
    mocks.bulkAdd.mockResolvedValue(undefined);
    mocks.createEvent.mockResolvedValue({});
    mocks.checkNotificationRulesForEvent.mockResolvedValue(undefined);

    await ml.logMlMetrics({
      projectId: 'project-id',
      runId: 'run-id',
      metrics: {
        loss: 0.4,
        accuracy: 0.89,
      },
      step: 12,
      epoch: 3,
      createdAt,
    });

    expect(mocks.createEvent).toHaveBeenCalledTimes(1);
    expect(mocks.createEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        name: ML_RUN_KEY_METRIC_IMPROVED_EVENT,
        projectId: 'project-id',
        deviceId: 'ml-run:run-id',
        sessionId: 'ml-run:run-id',
        createdAt,
        properties: expect.objectContaining({
          ml_project_id: 'ml-project-id',
          ml_project_name: 'Compression',
          ml_run_id: 'run-id',
          ml_run_name: 'Run 1',
          metric: 'loss',
          value: 0.4,
          previous_value: 0.5,
          improvement_direction: 'lower',
          step: 12,
          epoch: 3,
        }),
      })
    );
    expect(mocks.checkNotificationRulesForEvent).toHaveBeenCalledWith(
      deps,
      mocks.createEvent.mock.calls[0]?.[0]
    );
  });

  it('emits improved events using explicit metric directions', async () => {
    const createdAt = new Date('2026-07-02T10:30:00.000Z');
    mocks.db.mlRun.findFirst.mockResolvedValue({
      id: 'run-id',
      mlProjectId: 'ml-project-id',
      name: 'Run 1',
      keyMetrics: ['lpips'],
      metadata: {
        metricDirections: {
          lpips: 'down',
        },
      },
      summary: {
        lpips: 0.3,
      },
      status: 'running',
      startedAt: createdAt,
      mlProject: {
        name: 'Compression',
      },
    });
    mocks.db.mlRun.update.mockResolvedValue({});
    mocks.bulkAdd.mockResolvedValue(undefined);
    mocks.createEvent.mockResolvedValue({});
    mocks.checkNotificationRulesForEvent.mockResolvedValue(undefined);

    await ml.logMlMetrics({
      projectId: 'project-id',
      runId: 'run-id',
      metrics: {
        lpips: 0.2,
      },
      step: 13,
      createdAt,
    });

    expect(mocks.createEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        name: ML_RUN_KEY_METRIC_IMPROVED_EVENT,
        properties: expect.objectContaining({
          metric: 'lpips',
          value: 0.2,
          previous_value: 0.3,
          improvement_direction: 'lower',
        }),
      })
    );
  });

  it('emits a started event when metrics move a created run to running', async () => {
    const createdAt = new Date('2026-07-02T11:00:00.000Z');
    mocks.db.mlRun.findFirst.mockResolvedValue({
      id: 'run-id',
      mlProjectId: 'ml-project-id',
      name: 'Run 1',
      keyMetrics: [],
      metadata: {},
      summary: {},
      status: 'created',
      startedAt: null,
      mlProject: {
        name: 'Compression',
      },
    });
    mocks.db.mlRun.update.mockResolvedValue({});
    mocks.bulkAdd.mockResolvedValue(undefined);
    mocks.createEvent.mockResolvedValue({});
    mocks.checkNotificationRulesForEvent.mockResolvedValue(undefined);

    await ml.logMlMetrics({
      projectId: 'project-id',
      runId: 'run-id',
      metrics: {
        loss: 0.4,
      },
      createdAt,
    });

    expect(mocks.createEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        name: ML_RUN_STARTED_EVENT,
        projectId: 'project-id',
        createdAt,
        properties: expect.objectContaining({
          ml_project_id: 'ml-project-id',
          ml_run_id: 'run-id',
          status: 'running',
          previous_status: 'created',
        }),
      })
    );
  });
});

describe('ML run status events', () => {
  it('stores metric directions in run metadata when creating a run', async () => {
    const startedAt = new Date('2026-07-02T11:30:00.000Z');
    mocks.db.mlProject.findFirstOrThrow.mockResolvedValue({
      organizationId: 'org-id',
      name: 'Compression',
      runColumns: [],
    });
    mocks.db.mlRun.create.mockResolvedValue({
      id: 'run-id',
      projectId: 'project-id',
      mlProjectId: 'ml-project-id',
      name: 'Run 1',
      status: 'running',
      startedAt,
      endedAt: null,
      createdAt: startedAt,
      updatedAt: startedAt,
      tags: [],
      metadata: {
        dataset: 'val',
        metricDirections: {
          psnr: 'up',
          lpips: 'down',
        },
      },
      client: null,
      mlProject: {
        id: 'ml-project-id',
        name: 'Compression',
      },
    });
    mocks.createEvent.mockResolvedValue({});
    mocks.checkNotificationRulesForEvent.mockResolvedValue(undefined);

    await ml.createMlRun({
      projectId: 'project-id',
      mlProjectId: 'ml-project-id',
      name: 'Run 1',
      status: 'running',
      metadata: {
        dataset: 'val',
      },
      metricDirections: {
        psnr: 'up',
        lpips: 'down',
      },
    });

    expect(mocks.db.mlRun.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          metadata: {
            dataset: 'val',
            metricDirections: {
              psnr: 'up',
              lpips: 'down',
            },
          },
        }),
      })
    );
  });

  it('emits a started event when a run is created as running', async () => {
    const startedAt = new Date('2026-07-02T12:00:00.000Z');
    mocks.db.mlProject.findFirstOrThrow.mockResolvedValue({
      organizationId: 'org-id',
      name: 'Compression',
      runColumns: [],
    });
    mocks.db.mlRun.create.mockResolvedValue({
      id: 'run-id',
      projectId: 'project-id',
      mlProjectId: 'ml-project-id',
      name: 'Run 1',
      status: 'running',
      startedAt,
      endedAt: null,
      createdAt: startedAt,
      updatedAt: startedAt,
      tags: [],
      metadata: {},
      client: null,
      mlProject: {
        id: 'ml-project-id',
        name: 'Compression',
      },
    });
    mocks.createEvent.mockResolvedValue({});
    mocks.checkNotificationRulesForEvent.mockResolvedValue(undefined);

    await ml.createMlRun({
      projectId: 'project-id',
      mlProjectId: 'ml-project-id',
      name: 'Run 1',
      status: 'running',
    });

    expect(mocks.createEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        name: ML_RUN_STARTED_EVENT,
        projectId: 'project-id',
        createdAt: startedAt,
        properties: expect.objectContaining({
          ml_project_id: 'ml-project-id',
          ml_project_name: 'Compression',
          ml_run_id: 'run-id',
          ml_run_name: 'Run 1',
          status: 'running',
          previous_status: null,
        }),
      })
    );
  });

  it('emits an error event when a run transitions to failed', async () => {
    const updatedAt = new Date('2026-07-02T13:00:00.000Z');
    const endedAt = new Date('2026-07-02T13:05:00.000Z');
    mocks.db.mlRun.findFirst.mockResolvedValue({
      id: 'run-id',
      projectId: 'project-id',
      mlProjectId: 'ml-project-id',
      name: 'Run 1',
      status: 'running',
      startedAt: new Date('2026-07-02T12:00:00.000Z'),
      endedAt: null,
      updatedAt,
      tags: [],
      metadata: {},
      client: null,
      mlProject: {
        id: 'ml-project-id',
        name: 'Compression',
        runColumns: [],
      },
    });
    mocks.db.mlRun.update.mockResolvedValue({
      id: 'run-id',
      projectId: 'project-id',
      mlProjectId: 'ml-project-id',
      name: 'Run 1 failed',
      status: 'failed',
      startedAt: new Date('2026-07-02T12:00:00.000Z'),
      endedAt,
      updatedAt: endedAt,
      tags: [],
      metadata: {},
      client: null,
      mlProject: {
        id: 'ml-project-id',
        name: 'Compression',
        runColumns: [],
      },
    });
    mocks.createEvent.mockResolvedValue({});
    mocks.checkNotificationRulesForEvent.mockResolvedValue(undefined);

    await ml.updateMlRun({
      projectId: 'project-id',
      id: 'run-id',
      status: 'failed',
      name: 'Run 1 failed',
    });

    expect(mocks.createEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        name: ML_RUN_ERROR_EVENT,
        projectId: 'project-id',
        createdAt: endedAt,
        properties: expect.objectContaining({
          ml_project_id: 'ml-project-id',
          ml_project_name: 'Compression',
          ml_run_id: 'run-id',
          ml_run_name: 'Run 1 failed',
          status: 'failed',
          previous_status: 'running',
        }),
      })
    );
  });

  it('emits a canceled event and ends the run when a run transitions to canceled', async () => {
    const updatedAt = new Date('2026-07-02T14:00:00.000Z');
    const endedAt = new Date('2026-07-02T14:05:00.000Z');
    mocks.db.mlRun.findFirst.mockResolvedValue({
      id: 'run-id',
      projectId: 'project-id',
      mlProjectId: 'ml-project-id',
      name: 'Run 1',
      status: 'running',
      startedAt: new Date('2026-07-02T12:00:00.000Z'),
      endedAt: null,
      updatedAt,
      tags: [],
      metadata: {},
      client: null,
      mlProject: {
        id: 'ml-project-id',
        name: 'Compression',
        runColumns: [],
      },
    });
    mocks.db.mlRun.update.mockResolvedValue({
      id: 'run-id',
      projectId: 'project-id',
      mlProjectId: 'ml-project-id',
      name: 'Run 1',
      status: 'canceled',
      startedAt: new Date('2026-07-02T12:00:00.000Z'),
      endedAt,
      updatedAt: endedAt,
      tags: [],
      metadata: {},
      client: null,
      mlProject: {
        id: 'ml-project-id',
        name: 'Compression',
        runColumns: [],
      },
    });
    mocks.createEvent.mockResolvedValue({});
    mocks.checkNotificationRulesForEvent.mockResolvedValue(undefined);

    await ml.updateMlRun({
      projectId: 'project-id',
      id: 'run-id',
      status: 'canceled',
    });

    expect(mocks.db.mlRun.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'canceled',
          endedAt: expect.any(Date),
        }),
      })
    );
    expect(mocks.createEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'ml_run_canceled',
        projectId: 'project-id',
        createdAt: endedAt,
        properties: expect.objectContaining({
          ml_project_id: 'ml-project-id',
          ml_project_name: 'Compression',
          ml_run_id: 'run-id',
          ml_run_name: 'Run 1',
          status: 'canceled',
          previous_status: 'running',
        }),
      })
    );
  });
});

describe('ML image storage paths', () => {
  it('resolves keys inside the configured storage root', () => {
    expect(ml.getMlImageStoragePath('project/run/image.png')).toBe('/var/lib/openpanel/ml/project/run/image.png');
  });
  it('rejects keys that escape the storage root', () => {
    expect(() => ml.getMlImageStoragePath('../private.png')).toThrow('Invalid ML image storage key');
    expect(() => ml.getMlImageStoragePath('/tmp/private.png')).toThrow('Invalid ML image storage key');
  });
});
