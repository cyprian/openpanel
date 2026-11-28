import { checkNotificationRulesForEvent } from '../notification/src/notification-dispatch';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { readFile, unlink, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { sql, toStatement } from '@openpanel/db/src/clickhouse/sql';
import { TABLE_NAMES } from '../../shared/ch-tables';
import { chQuery as query } from '../../ch-query';
import type { ServiceDeps, Services } from '../../services';

export type MlRunSummary = Record<string, number>;
export type MlMetricPerformanceDirection = 'up' | 'down';
export type MlMetricDirections = Record<string, MlMetricPerformanceDirection>;
export type MlMetricImprovementDirection = 'higher' | 'lower';

export class MlUploadError extends Error {
  readonly status: number;
  constructor(message: string, options: {status: number}) { super(message); this.status = options.status; }
}
const DATA_URL_PATTERN = /^data:(image\/(?:png|jpeg|webp));base64,(.+)$/i;

export function createMlService(deps: ServiceDeps, services: () => Services) {
const chQuery = <T extends object>(statement: Parameters<typeof query>[1]): Promise<T[]> => query<T>(deps, statement);

type MlRunUpdateInput = {
  id: string;
  projectId: string;
  name?: string;
  status?: string;
  notes?: string | null;
  tags?: string[];
  config?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
  keyMetrics?: string[];
  metricDirections?: MlMetricDirections;
};

const ML_RUN_COLUMN_METRIC_PREFIX = 'metric:';
const ML_STANDARD_RUN_COLUMNS = new Set(['apiSource', 'tags']);
const LOWER_IS_BETTER_ML_METRIC_PATTERNS = [
  /(^|[_\s/.-])loss($|[_\s/.-])/i,
  /(^|[_\s/.-])error($|[_\s/.-])/i,
  /(^|[_\s/.-])err($|[_\s/.-])/i,
  /(^|[_\s/.-])mae($|[_\s/.-])/i,
  /(^|[_\s/.-])mse($|[_\s/.-])/i,
  /(^|[_\s/.-])rmse($|[_\s/.-])/i,
  /(^|[_\s/.-])mape($|[_\s/.-])/i,
  /(^|[_\s/.-])nll($|[_\s/.-])/i,
  /(^|[_\s/.-])perplexity($|[_\s/.-])/i,
  /(^|[_\s/.-])ppl($|[_\s/.-])/i,
  /(^|[_\s/.-])wer($|[_\s/.-])/i,
  /(^|[_\s/.-])cer($|[_\s/.-])/i,
  /(^|[_\s/.-])latency($|[_\s/.-])/i,
  /(^|[_\s/.-])duration($|[_\s/.-])/i,
  /(^|[_\s/.-])time($|[_\s/.-])/i,
  /(^|[_\s/.-])cost($|[_\s/.-])/i,
];

const ML_RUN_KEY_METRIC_IMPROVED_EVENT =
  'ml_run_key_metric_improved';
const ML_RUN_CREATED_EVENT = 'ml_run_created';
const ML_RUN_STARTED_EVENT = 'ml_run_started';
const ML_RUN_FINISHED_EVENT = 'ml_run_finished';
const ML_RUN_ERROR_EVENT = 'ml_run_error';
const ML_RUN_ENDED_STATUSES = ['finished', 'failed', 'crashed', 'canceled', 'stopped'];

const ML_IMAGE_STORAGE_PROVIDER_LOCAL = 'local';


function getMlImageStoragePath(storageKey: string) {
  const storageRoot = path.resolve(deps.config.ml?.storageDir ?? '/var/lib/openpanel/ml');
  const filePath = path.resolve(storageRoot, storageKey);
  const relativePath = path.relative(storageRoot, filePath);
  if (relativePath.startsWith('..') || path.isAbsolute(relativePath)) {
    throw new Error('Invalid ML image storage key');
  }

  return filePath;
}

async function listMlProjects(projectId: string) {
  const projects = await deps.db.mlProject.findMany({
    where: {
      projectId,
      archivedAt: null,
    },
    include: {
      client: {
        select: {
          id: true,
          name: true,
        },
      },
      _count: {
        select: {
          runs: true,
        },
      },
    },
    orderBy: {
      updatedAt: 'desc',
    },
  });

  if (projects.length === 0) {
    return [];
  }

  const storage = await deps.db.mlImage.groupBy({
    by: ['mlProjectId'],
    where: {
      projectId,
      mlProjectId: { in: projects.map((project) => project.id) },
      storageProvider: ML_IMAGE_STORAGE_PROVIDER_LOCAL,
    },
    _sum: { sizeBytes: true },
  });
  const storageByProject = new Map(
    storage.map((item) => [item.mlProjectId, item._sum.sizeBytes ?? 0]),
  );

  return projects.map((project) => ({
    ...project,
    storageBytes: storageByProject.get(project.id) ?? 0,
  }));
}

async function getMlProjectById(input: {
  id: string;
  projectId: string;
}) {
  return deps.db.mlProject.findFirst({
    where: {
      id: input.id,
      projectId: input.projectId,
      archivedAt: null,
    },
  });
}

async function createMlProject(input: {
  projectId: string;
  name: string;
  description?: string | null;
  clientId?: string | null;
}) {
  const project = await deps.db.project.findUniqueOrThrow({
    where: {
      id: input.projectId,
    },
    select: {
      organizationId: true,
    },
  });

  return deps.db.mlProject.create({
    data: {
      projectId: input.projectId,
      organizationId: project.organizationId,
      clientId: input.clientId,
      name: input.name,
      description: input.description,
    },
  });
}

async function resolveMlProject(input: {
  projectId: string;
  name: string;
  description?: string | null;
  clientId?: string | null;
}) {
  const project = await deps.db.project.findUniqueOrThrow({
    where: {
      id: input.projectId,
    },
    select: {
      organizationId: true,
    },
  });

  return deps.db.mlProject.upsert({
    where: {
      projectId_name: {
        projectId: input.projectId,
        name: input.name,
      },
    },
    update: {
      archivedAt: null,
      description: input.description ?? undefined,
      clientId: input.clientId ?? undefined,
    },
    create: {
      projectId: input.projectId,
      organizationId: project.organizationId,
      clientId: input.clientId,
      name: input.name,
      description: input.description,
    },
  });
}

async function updateMlProject(input: {
  id: string;
  projectId: string;
  name?: string;
  description?: string | null;
  runColumns?: string[];
}) {
  const project = await getMlProjectById(input);
  if (!project) {
    throw new Error('ML project not found');
  }

  const updatedProject = await deps.db.mlProject.update({
    where: {
      id: input.id,
    },
    data: {
      name: input.name,
      description: input.description,
      runColumns: input.runColumns,
    },
  });

  if (input.runColumns !== undefined) {
    await syncMlProjectRunKeyMetrics({
      projectId: input.projectId,
      mlProjectId: input.id,
      keyMetrics: getMlKeyMetricNamesFromRunColumns(input.runColumns),
    });
  }

  return updatedProject;
}

async function archiveMlProject(input: {
  id: string;
  projectId: string;
}) {
  const project = await getMlProjectById(input);
  if (!project) {
    throw new Error('ML project not found');
  }

  const localImages = await listLocalMlImageStorageKeys({
    projectId: input.projectId,
    mlProjectId: input.id,
  });

  await deps.db.mlProject.delete({
    where: {
      id: input.id,
    },
  });

  await deleteMlMetricPoints({
    projectId: input.projectId,
    mlProjectId: input.id,
  });
  await deleteLocalMlImageFiles(localImages);

  return project;
}

async function listMlRuns(input: {
  projectId: string;
  mlProjectId?: string;
  limit?: number;
}) {
  const runs = await deps.db.mlRun.findMany({
    where: {
      projectId: input.projectId,
      mlProjectId: input.mlProjectId,
      archivedAt: null,
    },
    include: {
      client: {
        select: {
          id: true,
          name: true,
        },
      },
      mlProject: true,
    },
    orderBy: {
      createdAt: 'desc',
    },
    take: input.limit,
  });

  return runs.map(withMlRunDisplayTags);
}

async function listLocalMlImageStorageKeys(input: {
  projectId: string;
  mlProjectId?: string;
  runId?: string;
  runIds?: string[];
}) {
  const images = await deps.db.mlImage.findMany({
    where: {
      projectId: input.projectId,
      mlProjectId: input.mlProjectId,
      runId: input.runId,
      ...(input.runIds ? { runId: { in: input.runIds } } : {}),
      storageProvider: ML_IMAGE_STORAGE_PROVIDER_LOCAL,
    },
    select: {
      storageKey: true,
    },
  });

  return images.map((image) => image.storageKey);
}

async function deleteMlMetricPoints(input: {
  projectId: string;
  mlProjectId?: string;
  runId?: string;
  runIds?: string[];
}) {
  const where = [
    sql`project_id = ${sql.string(input.projectId)}`,
    input.mlProjectId
      ? sql`ml_project_id = ${sql.string(input.mlProjectId)}`
      : '',
    input.runId ? sql`run_id = ${sql.string(input.runId)}` : '',
    input.runIds?.length
      ? sql`run_id IN ${sql.array('String', input.runIds)}`
      : '',
  ].filter((fragment): fragment is Exclude<typeof fragment, string> => typeof fragment !== 'string');

  await deps.ch.command({
    ...toStatement(deps.config.clickhouseClustered ? sql`DELETE FROM ${sql.id(`${TABLE_NAMES.ml_metric_points}_replicated`)} ON CLUSTER '{cluster}' WHERE ${sql.join(where, ' AND ')}` : sql`DELETE FROM ${sql.id(TABLE_NAMES.ml_metric_points)} WHERE ${sql.join(where, ' AND ')}`),
    clickhouse_settings: {
      lightweight_deletes_sync: '0',
    },
  });
}

async function deleteLocalMlImageFiles(storageKeys: string[]) {
  for (const storageKey of storageKeys) {
    try {
      await unlink(getMlImageStoragePath(storageKey));
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
        continue;
      }
      console.error('Failed to delete ML image file', { storageKey, error });
    }
  }
}

async function getMlRunById(input: {
  id: string;
  projectId: string;
}) {
  const run = await deps.db.mlRun.findFirst({
    where: {
      id: input.id,
      projectId: input.projectId,
      archivedAt: null,
    },
    include: {
      client: {
        select: {
          id: true,
          name: true,
        },
      },
      mlProject: true,
    },
  });

  return run ? withMlRunDisplayTags(run) : null;
}

async function createMlRun(input: {
  projectId: string;
  mlProjectId: string;
  clientId?: string | null;
  name?: string;
  status?: string;
  notes?: string | null;
  tags?: string[];
  config?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
  keyMetrics?: string[];
  metricDirections?: MlMetricDirections;
}) {
  const mlProject = await deps.db.mlProject.findFirstOrThrow({
    where: {
      id: input.mlProjectId,
      projectId: input.projectId,
      archivedAt: null,
    },
    select: {
      organizationId: true,
      name: true,
      runColumns: true,
    },
  });
  const keyMetrics = getUniqueStrings(input.keyMetrics ?? []);
  const metricDirections =
    input.metricDirections === undefined
      ? undefined
      : normalizeMlMetricDirections(input.metricDirections);
  const metadata = getMlRunMetadata(input.metadata, metricDirections);

  if (keyMetrics.length > 0) {
    const runColumns = getMlRunColumnsWithAddedKeyMetrics(
      mlProject.runColumns,
      keyMetrics
    );

    if (!areStringArraysEqual(runColumns, mlProject.runColumns)) {
      await deps.db.mlProject.update({
        where: {
          id: input.mlProjectId,
        },
        data: {
          runColumns,
        },
      });
    }
  }

  const run = await deps.db.mlRun.create({
    data: {
      projectId: input.projectId,
      organizationId: mlProject.organizationId,
      clientId: input.clientId,
      mlProjectId: input.mlProjectId,
      name: input.name ?? `Run ${new Date().toISOString()}`,
      status: input.status ?? 'created',
      startedAt: input.status === 'running' ? new Date() : undefined,
      notes: input.notes,
      tags: getMlRunTags(input.tags, metadata),
      config: input.config ?? {},
      metadata,
      keyMetrics,
      summary: {},
    },
    include: {
      client: {
        select: {
          id: true,
          name: true,
        },
      },
      mlProject: true,
    },
  });

  await emitMlRunStatusEvent({
    projectId: input.projectId,
    mlProjectId: input.mlProjectId,
    mlProjectName: mlProject.name,
    runId: run.id,
    runName: run.name,
    status: run.status,
    previousStatus: null,
    createdAt: getMlRunStatusEventCreatedAt(run),
  }).catch(() => null);

  return run;
}

function getMlRunTags(
  tags: string[] | undefined,
  metadata: Record<string, unknown> | undefined
) {
  return tags?.length ? tags : getMlRunTagsFromMetadata(metadata);
}

function getMlRunTagsFromMetadata(metadata: unknown) {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
    return [];
  }

  const tags = (metadata as Record<string, unknown>).tags;
  if (!Array.isArray(tags)) {
    return [];
  }

  return tags.filter((tag): tag is string => typeof tag === 'string' && !!tag);
}

function getMlMetricDirectionsFromMetadata(metadata: unknown) {
  const record = getRecord(metadata);
  return normalizeMlMetricDirections(
    record.metricDirections ??
      record.metric_directions ??
      record.performanceDirections ??
      record.performance_directions
  );
}

function getMlRunMetadata(
  metadata: Record<string, unknown> | undefined,
  metricDirections: MlMetricDirections | undefined
) {
  const base = metadata ?? {};
  if (metricDirections === undefined) {
    return base;
  }

  return {
    ...base,
    metricDirections,
  };
}

function getUpdatedMlRunMetadata(input: {
  currentMetadata: unknown;
  metadata?: Record<string, unknown>;
  metricDirections?: MlMetricDirections;
}) {
  if (input.metadata === undefined && input.metricDirections === undefined) {
    return undefined;
  }

  const metricDirections =
    input.metricDirections === undefined
      ? undefined
      : normalizeMlMetricDirections(input.metricDirections);

  return getMlRunMetadata(
    input.metadata ?? getRecord(input.currentMetadata),
    metricDirections
  );
}

function normalizeMlMetricDirections(value: unknown): MlMetricDirections {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {};
  }

  const result: MlMetricDirections = {};
  for (const [metric, direction] of Object.entries(value)) {
    const normalizedDirection = normalizeMlMetricDirection(direction);
    if (metric && normalizedDirection) {
      result[metric] = normalizedDirection;
    }
  }

  return result;
}

function normalizeMlMetricDirection(
  value: unknown
): MlMetricPerformanceDirection | null {
  if (typeof value !== 'string') {
    return null;
  }

  const normalized = value.toLowerCase();
  if (normalized === 'up' || normalized === 'higher') {
    return 'up';
  }

  if (normalized === 'down' || normalized === 'lower') {
    return 'down';
  }

  return null;
}

function getRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {};
  }

  return value as Record<string, unknown>;
}

function withMlRunDisplayTags<T extends { tags: string[]; metadata: unknown }>(
  run: T
) {
  if (run.tags.length > 0) {
    return run;
  }

  const tags = getMlRunTagsFromMetadata(run.metadata);
  return tags.length > 0 ? { ...run, tags } : run;
}

function isKeyMetricsOnlyMlRunUpdate(input: MlRunUpdateInput) {
  return (
    input.keyMetrics !== undefined &&
    input.metricDirections === undefined &&
    input.name === undefined &&
    input.status === undefined &&
    input.notes === undefined &&
    input.tags === undefined &&
    input.config === undefined &&
    input.metadata === undefined
  );
}

async function updateMlRun(input: MlRunUpdateInput) {
  const run = await getMlRunById(input);
  if (!run) {
    throw new Error('ML run not found');
  }
  const keyMetrics =
    input.keyMetrics === undefined
      ? undefined
      : getUniqueStrings(input.keyMetrics);
  const metadata = getUpdatedMlRunMetadata({
    currentMetadata: run.metadata,
    metadata: input.metadata,
    metricDirections: input.metricDirections,
  });

  const endedAt =
    input.status && ML_RUN_ENDED_STATUSES.includes(input.status)
      ? new Date()
      : undefined;
  const startedAt =
    input.status === 'running' && !run.startedAt ? new Date() : undefined;

  const updatedRun = await deps.db.mlRun.update({
    where: {
      id: input.id,
    },
    data: {
      name: input.name,
      status: input.status,
      notes: input.notes,
      tags: input.tags,
      config: input.config,
      metadata,
      keyMetrics,
      startedAt,
      endedAt,
      updatedAt: isKeyMetricsOnlyMlRunUpdate(input)
        ? run.updatedAt
        : undefined,
    },
    include: {
      client: {
        select: {
          id: true,
          name: true,
        },
      },
      mlProject: true,
    },
  });

  if (keyMetrics !== undefined) {
    const runColumns = getMlRunColumnsWithKeyMetrics(
      run.mlProject.runColumns,
      keyMetrics
    );

    if (!areStringArraysEqual(runColumns, run.mlProject.runColumns)) {
      await deps.db.mlProject.update({
        where: {
          id: run.mlProjectId,
        },
        data: {
          runColumns,
        },
      });
    }

    await syncMlProjectRunKeyMetrics({
      projectId: input.projectId,
      mlProjectId: run.mlProjectId,
      keyMetrics,
    });
  }

  if (input.status && input.status !== run.status) {
    await emitMlRunStatusEvent({
      projectId: input.projectId,
      mlProjectId: run.mlProjectId,
      mlProjectName: run.mlProject.name,
      runId: run.id,
      runName: updatedRun.name,
      status: input.status,
      previousStatus: run.status,
      createdAt: getMlRunStatusEventCreatedAt(updatedRun),
    }).catch(() => null);
  }

  return updatedRun;
}

function getMlKeyMetricNamesFromRunColumns(columns: string[]) {
  const metrics: string[] = [];
  const seen = new Set<string>();

  for (const column of columns) {
    const metric = getMlKeyMetricNameFromRunColumn(column);

    if (metric && !seen.has(metric)) {
      seen.add(metric);
      metrics.push(metric);
    }
  }

  return metrics;
}

function getMlKeyMetricNameFromRunColumn(column: string) {
  if (column.startsWith(ML_RUN_COLUMN_METRIC_PREFIX)) {
    return column.slice(ML_RUN_COLUMN_METRIC_PREFIX.length);
  }

  return ML_STANDARD_RUN_COLUMNS.has(column) ? '' : column;
}

function getMlRunColumnsWithKeyMetrics(
  columns: string[],
  keyMetrics: string[]
) {
  const standardColumns = columns.filter(
    (column) =>
      ML_STANDARD_RUN_COLUMNS.has(column) &&
      !column.startsWith(ML_RUN_COLUMN_METRIC_PREFIX)
  );
  const metricColumns = getUniqueStrings(keyMetrics).map(
    (metric) => `${ML_RUN_COLUMN_METRIC_PREFIX}${metric}`
  );

  return [...standardColumns, ...metricColumns];
}

function getMlRunColumnsWithAddedKeyMetrics(
  columns: string[],
  keyMetrics: string[]
) {
  const existingMetricNames = new Set(
    columns.map(getMlKeyMetricNameFromRunColumn).filter(Boolean)
  );
  const addedMetricColumns = getUniqueStrings(keyMetrics)
    .filter((metric) => !existingMetricNames.has(metric))
    .map((metric) => `${ML_RUN_COLUMN_METRIC_PREFIX}${metric}`);

  return [...columns, ...addedMetricColumns];
}

async function syncMlProjectRunKeyMetrics(input: {
  projectId: string;
  mlProjectId: string;
  keyMetrics: string[];
}) {
  const runs = await deps.db.mlRun.findMany({
    where: {
      projectId: input.projectId,
      mlProjectId: input.mlProjectId,
      archivedAt: null,
    },
    select: {
      id: true,
      keyMetrics: true,
      updatedAt: true,
    },
  });
  const keyMetrics = getUniqueStrings(input.keyMetrics);
  const updates = runs
    .filter((run) => !areStringArraysEqual(run.keyMetrics, keyMetrics))
    .map((run) =>
      deps.db.mlRun.update({
        where: {
          id: run.id,
        },
        data: {
          keyMetrics,
          updatedAt: run.updatedAt,
        },
      })
    );

  await Promise.all(updates);
}

function getUniqueStrings(values: string[]) {
  return [...new Set(values.filter(Boolean))];
}

function areStringArraysEqual(a: string[], b: string[]) {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

async function archiveMlRun(input: {
  id: string;
  projectId: string;
}) {
  const run = await getMlRunById(input);
  if (!run) {
    throw new Error('ML run not found');
  }

  const localImages = await listLocalMlImageStorageKeys({
    projectId: input.projectId,
    runId: input.id,
  });

  await deps.db.mlRun.delete({
    where: {
      id: input.id,
    },
  });

  await deleteMlMetricPoints({
    projectId: input.projectId,
    runId: input.id,
  });
  await deleteLocalMlImageFiles(localImages);

  return run;
}

async function archiveMlRuns(input: {
  ids: string[];
  projectId: string;
}) {
  const ids = getUniqueStrings(input.ids);
  if (ids.length === 0) {
    return [];
  }

  const runs = await deps.db.mlRun.findMany({
    where: {
      id: {
        in: ids,
      },
      projectId: input.projectId,
      archivedAt: null,
    },
  });

  if (runs.length !== ids.length) {
    throw new Error('One or more ML runs were not found');
  }

  const localImages = await listLocalMlImageStorageKeys({
    projectId: input.projectId,
    runIds: ids,
  });

  await deps.db.mlRun.deleteMany({
    where: {
      id: {
        in: ids,
      },
      projectId: input.projectId,
    },
  });

  await deleteMlMetricPoints({
    projectId: input.projectId,
    runIds: ids,
  });
  await deleteLocalMlImageFiles(localImages);

  return runs;
}

async function logMlMetrics(input: {
  projectId: string;
  runId: string;
  metrics: Record<string, number>;
  step?: number;
  epoch?: number | null;
  createdAt?: Date;
}) {
  const run = await deps.db.mlRun.findFirst({
    where: {
      id: input.runId,
      projectId: input.projectId,
      archivedAt: null,
    },
    select: {
      id: true,
      mlProjectId: true,
      name: true,
      keyMetrics: true,
      metadata: true,
      summary: true,
      status: true,
      startedAt: true,
      mlProject: {
        select: {
          name: true,
        },
      },
    },
  });
  if (!run) {
    throw new Error('ML run not found');
  }

  const previousSummary = (run.summary ?? {}) as MlRunSummary;
  const summary = {
    ...previousSummary,
    ...input.metrics,
  };
  const step = input.step ?? Date.now();
  const metricDirections = getMlMetricDirectionsFromMetadata(run.metadata);
  const improvedKeyMetrics = getImprovedMlRunKeyMetrics({
    keyMetrics: run.keyMetrics,
    previousSummary,
    metrics: input.metrics,
    metricDirections,
  });

  await Promise.all([
    deps.buffers.mlMetric.bulkAdd(
      Object.entries(input.metrics).map(([metric, value]) => ({
        projectId: input.projectId,
        mlProjectId: run.mlProjectId,
        runId: input.runId,
        metric,
        value,
        step,
        epoch: input.epoch,
        createdAt: input.createdAt,
      }))
    ),
    deps.db.mlRun.update({
      where: {
        id: input.runId,
      },
      data: {
        summary,
        status: run.status === 'created' ? 'running' : undefined,
        startedAt: run.startedAt ?? new Date(),
      },
    }),
    emitMlRunKeyMetricImprovedEvents({
      projectId: input.projectId,
      mlProjectId: run.mlProjectId,
      mlProjectName: run.mlProject.name,
      runId: input.runId,
      runName: run.name,
      improvedKeyMetrics,
      step,
      epoch: input.epoch,
      createdAt: input.createdAt,
    }).catch(() => null),
    run.status === 'created'
      ? emitMlRunStatusEvent({
          projectId: input.projectId,
          mlProjectId: run.mlProjectId,
          mlProjectName: run.mlProject.name,
          runId: input.runId,
          runName: run.name,
          status: 'running',
          previousStatus: run.status,
          createdAt: input.createdAt,
        }).catch(() => null)
      : Promise.resolve(),
  ]);

  return {
    accepted: Object.keys(input.metrics).length,
    step,
  };
}


function getMlMetricImprovementDirection(
  metric: string,
  metricDirections?: MlMetricDirections
): MlMetricImprovementDirection {
  const explicitDirection = metricDirections?.[metric];
  if (explicitDirection === 'down') {
    return 'lower';
  }
  if (explicitDirection === 'up') {
    return 'higher';
  }

  return LOWER_IS_BETTER_ML_METRIC_PATTERNS.some((pattern) =>
    pattern.test(metric)
  )
    ? 'lower'
    : 'higher';
}

function hasMlMetricImproved(input: {
  metric: string;
  previousValue: number;
  value: number;
  metricDirections?: MlMetricDirections;
}) {
  if (!Number.isFinite(input.previousValue) || !Number.isFinite(input.value)) {
    return false;
  }

  const direction = getMlMetricImprovementDirection(
    input.metric,
    input.metricDirections
  );
  return direction === 'lower'
    ? input.value < input.previousValue
    : input.value > input.previousValue;
}

function getImprovedMlRunKeyMetrics(input: {
  keyMetrics: string[];
  previousSummary: MlRunSummary;
  metrics: Record<string, number>;
  metricDirections: MlMetricDirections;
}) {
  const keyMetrics = new Set(input.keyMetrics);

  return Object.entries(input.metrics).flatMap(([metric, value]) => {
    if (!keyMetrics.has(metric)) {
      return [];
    }

    const previousValue = input.previousSummary[metric];
    if (
      typeof previousValue !== 'number' ||
      !hasMlMetricImproved({
        metric,
        previousValue,
        value,
        metricDirections: input.metricDirections,
      })
    ) {
      return [];
    }

    const direction = getMlMetricImprovementDirection(
      metric,
      input.metricDirections
    );
    const improvement =
      direction === 'lower' ? previousValue - value : value - previousValue;
    const relativeImprovement =
      previousValue === 0 ? null : improvement / Math.abs(previousValue);

    return [
      {
        metric,
        value,
        previousValue,
        direction,
        improvement,
        relativeImprovement,
      },
    ];
  });
}

async function emitMlRunKeyMetricImprovedEvents(input: {
  projectId: string;
  mlProjectId: string;
  mlProjectName: string;
  runId: string;
  runName: string;
  improvedKeyMetrics: ReturnType<typeof getImprovedMlRunKeyMetrics>;
  step: number;
  epoch?: number | null;
  createdAt?: Date;
}) {
  const createdAt = input.createdAt ?? new Date();

  await Promise.all(
    input.improvedKeyMetrics.map(async (metric) => {
      const payload = {
        name: ML_RUN_KEY_METRIC_IMPROVED_EVENT,
        deviceId: `ml-run:${input.runId}`,
        profileId: `ml-run:${input.runId}`,
        projectId: input.projectId,
        sessionId: `ml-run:${input.runId}`,
        path: '',
        origin: '',
        referrer: undefined,
        referrerName: undefined,
        referrerType: undefined,
        createdAt,
        properties: {
          ml_project_id: input.mlProjectId,
          ml_project_name: input.mlProjectName,
          ml_run_id: input.runId,
          ml_run_name: input.runName,
          metric: metric.metric,
          value: metric.value,
          previous_value: metric.previousValue,
          improvement: metric.improvement,
          relative_improvement: metric.relativeImprovement,
          improvement_direction: metric.direction,
          step: input.step,
          epoch: input.epoch ?? null,
        },
        sdkName: 'openpanel-ml',
        sdkVersion: undefined,
        groups: [],
      };

      await Promise.all([
        services().event.create(payload),
        checkNotificationRulesForEvent(deps, payload).catch(() => null),
      ]);
    })
  );
}

function getMlRunStatusEventName(status: string) {
  switch (status) {
    case 'created':
      return ML_RUN_CREATED_EVENT;
    case 'running':
      return ML_RUN_STARTED_EVENT;
    case 'finished':
      return ML_RUN_FINISHED_EVENT;
    case 'failed':
    case 'crashed':
      return ML_RUN_ERROR_EVENT;
    default:
      return `ml_run_${status}`;
  }
}

function getMlRunStatusEventCreatedAt(run: {
  status: string;
  startedAt?: Date | null;
  endedAt?: Date | null;
  createdAt?: Date | null;
  updatedAt?: Date | null;
}) {
  if (run.status === 'running' && run.startedAt) {
    return run.startedAt;
  }

  if (ML_RUN_ENDED_STATUSES.includes(run.status) && run.endedAt) {
    return run.endedAt;
  }

  return run.updatedAt ?? run.createdAt ?? new Date();
}

async function emitMlRunStatusEvent(input: {
  projectId: string;
  mlProjectId: string;
  mlProjectName: string;
  runId: string;
  runName: string;
  status: string;
  previousStatus: string | null;
  createdAt?: Date | null;
}) {
  const payload = {
    name: getMlRunStatusEventName(input.status),
    deviceId: `ml-run:${input.runId}`,
    profileId: `ml-run:${input.runId}`,
    projectId: input.projectId,
    sessionId: `ml-run:${input.runId}`,
    path: '',
    origin: '',
    referrer: undefined,
    referrerName: undefined,
    referrerType: undefined,
    createdAt: input.createdAt ?? new Date(),
    properties: {
      ml_project_id: input.mlProjectId,
      ml_project_name: input.mlProjectName,
      ml_run_id: input.runId,
      ml_run_name: input.runName,
      status: input.status,
      previous_status: input.previousStatus,
    },
    sdkName: 'openpanel-ml',
    sdkVersion: undefined,
    groups: [],
  };

  await Promise.all([
    services().event.create(payload),
    checkNotificationRulesForEvent(deps, payload).catch(() => null),
  ]);
}

async function getMlMetricNames(input: {
  projectId: string;
  mlProjectId?: string;
  runId?: string;
}) {
  const where = [
    sql`project_id = ${sql.string(input.projectId)}`,
    input.mlProjectId
      ? sql`ml_project_id = ${sql.string(input.mlProjectId)}`
      : '',
    input.runId ? sql`run_id = ${sql.string(input.runId)}` : '',
  ].filter((fragment): fragment is Exclude<typeof fragment, string> => typeof fragment !== 'string');
  return chQuery<{ metric: string }>(
    sql`SELECT DISTINCT metric FROM ${sql.id(TABLE_NAMES.ml_metric_points)} WHERE ${sql.join(where, ' AND ')} ORDER BY metric ASC`
  );
}

async function getMlMetricSeries(input: {
  projectId: string;
  runIds: string[];
  metric: string;
}) {
  if (input.runIds.length === 0) {
    return [];
  }
  return chQuery<{
    run_id: string;
    step: number;
    value: number;
    created_at: string;
  }>(
    sql`SELECT run_id, step, value, created_at
     FROM ${sql.id(TABLE_NAMES.ml_metric_points)}
     WHERE project_id = ${sql.string(input.projectId)}
       AND run_id IN ${sql.array('String', input.runIds)}
       AND metric = ${sql.string(input.metric)}
     ORDER BY step ASC, created_at ASC`
  );
}

async function createMlImage(input: {
  projectId: string;
  runId: string;
  name: string;
  step?: number;
  epoch?: number | null;
  caption?: string | null;
  filename: string;
  contentType: string;
  sizeBytes: number;
  width?: number | null;
  height?: number | null;
  storageProvider?: string;
  storageKey: string;
  url?: string;
  metadata?: Record<string, unknown>;
}) {
  const run = await deps.db.mlRun.findFirstOrThrow({
    where: {
      id: input.runId,
      projectId: input.projectId,
      archivedAt: null,
    },
    select: {
      id: true,
      mlProjectId: true,
      organizationId: true,
    },
  });

  return deps.db.mlImage.create({
    data: {
      projectId: input.projectId,
      organizationId: run.organizationId,
      mlProjectId: run.mlProjectId,
      runId: run.id,
      kind: input.name,
      step: input.step,
      epoch: input.epoch,
      caption: input.caption,
      filename: input.filename,
      contentType: input.contentType,
      sizeBytes: input.sizeBytes,
      width: input.width,
      height: input.height,
      storageProvider: input.storageProvider ?? ML_IMAGE_STORAGE_PROVIDER_LOCAL,
      storageKey: input.storageKey,
      url: input.url ?? `ml://${input.storageProvider ?? ML_IMAGE_STORAGE_PROVIDER_LOCAL}/${input.storageKey}`,
      metadata: input.metadata ?? {},
    },
  });
}

async function listMlImages(input: {
  projectId: string;
  runId: string;
  name?: string;
  step?: number;
  epoch?: number;
  limit?: number;
}) {
  return deps.db.mlImage.findMany({
    where: {
      projectId: input.projectId,
      runId: input.runId,
      kind: input.name,
      step: input.step,
      epoch: input.epoch,
    },
    orderBy: {
      createdAt: 'desc',
    },
    take: Math.min(input.limit ?? 60, 100),
  });
}

async function listMlImagesWithData(input: {
  projectId: string;
  runId: string;
  name?: string;
  step?: number;
  epoch?: number;
  limit?: number;
}) {
  const images = await listMlImages(input);

  return Promise.all(
    images.map(async (image) => {
      if (image.storageProvider !== ML_IMAGE_STORAGE_PROVIDER_LOCAL) {
        return attachMlImageDisplayFields(image, image.url);
      }

      try {
        const buffer = await readFile(getMlImageStoragePath(image.storageKey));
        return attachMlImageDisplayFields(
          image,
          `data:${image.contentType};base64,${buffer.toString('base64')}`
        );
      } catch {
        return attachMlImageDisplayFields(image, '');
      }
    })
  );
}

async function createMlEvaluationRow(input: {
  projectId: string;
  runId: string;
  sampleId?: string | null;
  step?: number;
  epoch?: number | null;
  imageIds?: string[];
  metrics?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
}) {
  const run = await deps.db.mlRun.findFirstOrThrow({
    where: {
      id: input.runId,
      projectId: input.projectId,
      archivedAt: null,
    },
    select: {
      id: true,
      mlProjectId: true,
      organizationId: true,
    },
  });

  return deps.db.mlEvaluationRow.create({
    data: {
      projectId: input.projectId,
      organizationId: run.organizationId,
      mlProjectId: run.mlProjectId,
      runId: run.id,
      sampleId: input.sampleId,
      step: input.step,
      epoch: input.epoch,
      imageIds: input.imageIds ?? [],
      metrics: input.metrics ?? {},
      metadata: input.metadata ?? {},
    },
  });
}

async function listMlEvaluationRows(input: {
  projectId: string;
  runId: string;
  step?: number;
  search?: string;
  page?: number;
  pageSize?: number;
  sortBy?: string;
  sortDirection?: 'asc' | 'desc';
}) {
  const pageSize = Math.min(input.pageSize ?? 25, 100);
  const page = Math.max(input.page ?? 1, 1);
  const where = {
    projectId: input.projectId,
    runId: input.runId,
    step: input.step,
    ...(input.search
      ? {
          sampleId: {
            contains: input.search,
            mode: 'insensitive' as const,
          },
        }
      : {}),
  };
  const orderBy = getEvaluationRowOrderBy(input.sortBy, input.sortDirection);
  const [rows, total] = await Promise.all([
    deps.db.mlEvaluationRow.findMany({
      where,
      orderBy,
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    deps.db.mlEvaluationRow.count({ where }),
  ]);

  const imageIds = [...new Set(rows.flatMap((row) => row.imageIds))];
  const images = imageIds.length
    ? await listMlImagesByIdsWithData({
        projectId: input.projectId,
        runId: input.runId,
        ids: imageIds,
      })
    : [];
  const imagesById = new Map(images.map((image) => [image.id, image]));
  const rowsWithImages = rows.map((row) => ({
    ...row,
    images: row.imageIds
      .map((id) => imagesById.get(id))
      .filter((image): image is NonNullable<typeof image> => !!image),
  }));
  const metricKeys = getUniqueMetricKeys(rows.map((row) => row.metrics));

  return {
    rows: rowsWithImages,
    metricKeys,
    page,
    pageSize,
    total,
    totalPages: Math.max(Math.ceil(total / pageSize), 1),
  };
}

async function listMlEvaluationImageTimeline(input: {
  projectId: string;
  runId: string;
  evaluationRowId: string;
  imageName: string;
  limit?: number | null;
}) {
  const anchorRow = await deps.db.mlEvaluationRow.findFirstOrThrow({
    where: {
      id: input.evaluationRowId,
      projectId: input.projectId,
      runId: input.runId,
    },
    select: {
      id: true,
      sampleId: true,
    },
  });
  const rows = await deps.db.mlEvaluationRow.findMany({
    where: {
      projectId: input.projectId,
      runId: input.runId,
      ...(anchorRow.sampleId
        ? { sampleId: anchorRow.sampleId }
        : { id: anchorRow.id }),
    },
    orderBy: [
      {
        step: 'asc',
      },
      {
        createdAt: 'asc',
      },
    ],
    take: input.limit === null ? undefined : Math.min(input.limit ?? 200, 500),
  });
  const imageIds = [...new Set(rows.flatMap((row) => row.imageIds))];
  const images = imageIds.length
    ? await listMlImagesByIdsWithData({
        projectId: input.projectId,
        runId: input.runId,
        ids: imageIds,
      })
    : [];
  const imagesById = new Map(images.map((image) => [image.id, image]));

  return rows.flatMap((row) => {
    const image = row.imageIds
      .map((id) => imagesById.get(id))
      .find((item) => item?.name === input.imageName && item.dataUrl);

    if (!image) {
      return [];
    }

    return [
      {
        ...image,
        evaluationRowId: row.id,
        evaluationStep: row.step,
        evaluationEpoch: row.epoch,
      },
    ];
  });
}

async function listMlEvaluationSteps(input: {
  projectId: string;
  runId: string;
}) {
  const steps = await deps.db.mlEvaluationRow.groupBy({
    by: ['step'],
    where: {
      projectId: input.projectId,
      runId: input.runId,
      step: {
        not: null,
      },
    },
    _count: {
      _all: true,
    },
    orderBy: {
      step: 'desc',
    },
  });

  return steps.flatMap((step) => {
    if (step.step === null) {
      return [];
    }

    return [
      {
        step: step.step,
        count: step._count._all,
      },
    ];
  });
}

async function listMlImagesByIdsWithData(input: {
  projectId: string;
  runId: string;
  ids: string[];
}) {
  const images = await deps.db.mlImage.findMany({
    where: {
      projectId: input.projectId,
      runId: input.runId,
      id: {
        in: input.ids,
      },
    },
  });

  return Promise.all(
    images.map(async (image) => {
      if (image.storageProvider !== ML_IMAGE_STORAGE_PROVIDER_LOCAL) {
        return attachMlImageDisplayFields(image, image.url);
      }

      try {
        const buffer = await readFile(getMlImageStoragePath(image.storageKey));
        return attachMlImageDisplayFields(
          image,
          `data:${image.contentType};base64,${buffer.toString('base64')}`
        );
      } catch {
        return attachMlImageDisplayFields(image, '');
      }
    })
  );
}

function attachMlImageDisplayFields<T extends { kind: string }>(
  image: T,
  dataUrl: string
) {
  return {
    ...image,
    name: image.kind,
    dataUrl,
  };
}

function getEvaluationRowOrderBy(
  sortBy: string | undefined,
  sortDirection: 'asc' | 'desc' | undefined
) {
  const direction = sortDirection ?? 'desc';
  if (sortBy === 'sampleId') {
    return { sampleId: direction };
  }
  if (sortBy === 'step') {
    return { step: direction };
  }
  if (sortBy === 'epoch') {
    return { epoch: direction };
  }

  return { createdAt: direction };
}

function getUniqueMetricKeys(values: unknown[]) {
  const keys = new Set<string>();
  for (const value of values) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      continue;
    }
    for (const [key, item] of Object.entries(value)) {
      if (typeof item === 'number') {
        keys.add(key);
      }
    }
  }

  return [...keys].sort();
}

async function persistMlImage({
  projectId,
  run,
  name,
  image,
  step,
  epoch,
}: {
  projectId: string;
  run: { id: string; mlProjectId: string };
  name: string;
  image: {
    name: string;
    image: string;
    filename?: string;
    contentType?: string;
    caption?: string | null;
    metadata?: Record<string, unknown>;
  };
  step?: number;
  epoch?: number | null;
}) {
  const decoded = decodeImagePayload(image);
  const imageMetadata = await readImageMetadata(decoded.buffer);
  const filename = getSafeImageFilename(image.filename, decoded.contentType);
  const storageKey = path.posix.join(
    'images',
    projectId,
    run.mlProjectId,
    run.id,
    `${randomUUID()}-${filename}`
  );
  const filePath = getMlImageStoragePath(storageKey);

  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, decoded.buffer);

  return createMlImage({
    projectId,
    runId: run.id,
    name,
    step,
    epoch,
    caption: image.caption,
    filename,
    contentType: decoded.contentType,
    sizeBytes: decoded.buffer.byteLength,
    width: imageMetadata.width,
    height: imageMetadata.height,
    storageKey,
    metadata: image.metadata,
  });
}

function decodeImagePayload(input: {
  image: string;
  contentType?: string;
}) {
  const match = input.image.match(DATA_URL_PATTERN);
  const contentType = match?.[1] ?? input.contentType;
  const encoded = match?.[2] ?? input.image;
  if (!contentType) {
    throw new MlUploadError('Missing image content type', { status: 400 });
  }
  if (!['image/png', 'image/jpeg', 'image/webp'].includes(contentType)) {
    throw new MlUploadError('Unsupported image content type', { status: 400 });
  }

  const buffer = Buffer.from(encoded, 'base64');
  if (buffer.byteLength === 0) {
    throw new MlUploadError('Image payload is empty', { status: 400 });
  }
  if (buffer.byteLength > (deps.config.ml?.imageMaxBytes ?? 10 * 1024 * 1024)) {
    throw new MlUploadError('Image payload exceeds the configured size limit', {
      status: 413,
    });
  }

  return {
    buffer,
    contentType,
  };
}

async function readImageMetadata(buffer: Buffer) {
  try {
    const metadata = await sharp(buffer).metadata();
    if (!['png', 'jpeg', 'webp'].includes(metadata.format ?? '')) {
      throw new MlUploadError('Unsupported image format', { status: 400 });
    }

    return {
      width: metadata.width,
      height: metadata.height,
    };
  } catch (error) {
    if (error instanceof MlUploadError) {
      throw error;
    }
    throw new MlUploadError('Invalid image payload', { status: 400 });
  }
}

function getSafeImageFilename(filename: string | undefined, contentType: string) {
  const fallback = `image.${contentType.split('/')[1] ?? 'png'}`;
  const selected = filename?.trim() || fallback;
  const withoutPath = selected.split(/[\\/]/).at(-1) ?? fallback;
  return withoutPath.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120) || fallback;
}

return { persistMlImage, getMlImageStoragePath, listMlProjects, getMlProjectById, createMlProject, resolveMlProject, updateMlProject, archiveMlProject, listMlRuns, getMlRunById, createMlRun, getMlRunTags, getMlRunTagsFromMetadata, getMlMetricDirectionsFromMetadata, isKeyMetricsOnlyMlRunUpdate, updateMlRun, getMlKeyMetricNamesFromRunColumns, getMlRunColumnsWithKeyMetrics, getMlRunColumnsWithAddedKeyMetrics, archiveMlRun, archiveMlRuns, logMlMetrics, getMlMetricImprovementDirection, hasMlMetricImproved, getMlMetricNames, getMlMetricSeries, createMlImage, listMlImages, listMlImagesWithData, createMlEvaluationRow, listMlEvaluationRows, listMlEvaluationImageTimeline, listMlEvaluationSteps };
}
