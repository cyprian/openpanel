import { z } from 'zod';
import { createTRPCRouter, protectedProcedure } from '../../rpc/base';
import { TRPCNotFoundError } from '../../rpc/errors';
import { zMlMetricLog, zMlProjectCreate, zMlProjectUpdate, zMlRunCreate, zMlRunUpdate } from './ml.constants';
export const mlRouter = createTRPCRouter({
  projects: protectedProcedure
    .input(z.object({ projectId: z.string() }))
    .query(({ input, ctx }) => ctx.services.ml.listMlProjects(input.projectId)),

  project: protectedProcedure
    .input(z.object({ id: z.string(), projectId: z.string() }))
    .query(async ({ input, ctx }) => {
      const project = await ctx.services.ml.getMlProjectById(input);
      if (!project) {
        throw new TRPCNotFoundError('ML project not found');
      }
      return project;
    }),

  createProject: protectedProcedure
    .input(zMlProjectCreate)
    .mutation(({ input, ctx }) => ctx.services.ml.createMlProject(input)),

  updateProject: protectedProcedure
    .input(zMlProjectUpdate)
    .mutation(({ input, ctx }) => ctx.services.ml.updateMlProject(input)),

  archiveProject: protectedProcedure
    .input(z.object({ id: z.string(), projectId: z.string() }))
    .mutation(({ input, ctx }) => ctx.services.ml.archiveMlProject(input)),

  runs: protectedProcedure
    .input(
      z.object({
        projectId: z.string(),
        mlProjectId: z.string().optional(),
        limit: z.number().int().positive().max(100).optional(),
      })
    )
    .query(({ input, ctx }) => ctx.services.ml.listMlRuns(input)),

  run: protectedProcedure
    .input(z.object({ id: z.string(), projectId: z.string() }))
    .query(async ({ input, ctx }) => {
      const run = await ctx.services.ml.getMlRunById(input);
      if (!run) {
        throw new TRPCNotFoundError('ML run not found');
      }
      return run;
    }),

  createRun: protectedProcedure
    .input(zMlRunCreate)
    .mutation(({ input, ctx }) => ctx.services.ml.createMlRun(input)),

  updateRun: protectedProcedure
    .input(zMlRunUpdate)
    .mutation(({ input, ctx }) => ctx.services.ml.updateMlRun(input)),

  archiveRun: protectedProcedure
    .input(z.object({ id: z.string(), projectId: z.string() }))
    .mutation(({ input, ctx }) => ctx.services.ml.archiveMlRun(input)),

  archiveRuns: protectedProcedure
    .input(
      z.object({
        ids: z.array(z.string()).min(1).max(100),
        projectId: z.string(),
      })
    )
    .mutation(({ input, ctx }) => ctx.services.ml.archiveMlRuns(input)),

  logMetrics: protectedProcedure
    .input(
      zMlMetricLog.extend({
        projectId: z.string(),
        runId: z.string(),
      })
    )
    .mutation(({ input, ctx }) =>
      ctx.services.ml.logMlMetrics({
        projectId: input.projectId,
        runId: input.runId,
        metrics: input.metrics,
        step: input.step,
        epoch: input.epoch,
        createdAt: input.timestamp ? new Date(input.timestamp) : undefined,
      })
    ),

  metricNames: protectedProcedure
    .input(
      z.object({
        projectId: z.string(),
        runId: z.string().optional(),
        mlProjectId: z.string().optional(),
      })
    )
    .query(({ input, ctx }) => ctx.services.ml.getMlMetricNames(input)),

  metricSeries: protectedProcedure
    .input(
      z.object({
        projectId: z.string(),
        runIds: z.array(z.string()).default([]),
        metric: z.string(),
      })
    )
    .query(({ input, ctx }) => ctx.services.ml.getMlMetricSeries(input)),

  images: protectedProcedure
    .input(
      z.object({
        projectId: z.string(),
        runId: z.string(),
        name: z.string().optional(),
        step: z.number().int().nonnegative().optional(),
        epoch: z.number().int().nonnegative().optional(),
        limit: z.number().int().positive().max(100).default(60),
      })
    )
    .query(({ input, ctx }) => ctx.services.ml.listMlImagesWithData(input)),

  evaluationRows: protectedProcedure
    .input(
      z.object({
        projectId: z.string(),
        runId: z.string(),
        step: z.number().int().nonnegative().optional(),
        search: z.string().optional(),
        page: z.number().int().positive().default(1),
        pageSize: z.number().int().positive().max(100).default(25),
        sortBy: z.string().optional(),
        sortDirection: z.enum(['asc', 'desc']).default('desc'),
      })
    )
    .query(({ input, ctx }) => ctx.services.ml.listMlEvaluationRows(input)),

  evaluationImageTimeline: protectedProcedure
    .input(
      z.object({
        projectId: z.string(),
        runId: z.string(),
        evaluationRowId: z.string(),
        imageName: z.string().min(1),
        limit: z.number().int().positive().max(500).nullable().default(200),
      })
    )
    .query(({ input, ctx }) => ctx.services.ml.listMlEvaluationImageTimeline(input)),

  evaluationSteps: protectedProcedure
    .input(
      z.object({
        projectId: z.string(),
        runId: z.string(),
      })
    )
    .query(({ input, ctx }) => ctx.services.ml.listMlEvaluationSteps(input)),
});
