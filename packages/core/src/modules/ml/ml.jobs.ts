import { z } from 'zod';
import { defineJob } from '../../jobs/define';
export const mlCronJobs = { flushMlMetrics: defineJob({ payload: z.null(), cron: { every: 10_000 }, handler: async ({ctx}) => { await ctx.buffers.mlMetric.tryFlush({trigger:'cron'}); } }) };
