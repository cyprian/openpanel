import { expect, mock, test } from 'bun:test';
import client from 'prom-client';
import type { Buffers } from './create-buffers';
import type { BaseBuffer } from './base-buffer';
import { registerBufferMetrics } from './buffer.metrics';

function buffer(name: string) {
  return { name, getBufferSize: mock(async () => name === 'mlMetric' ? 7 : 0), getPendingLocalCount: () => 0,
    flushObserver: null, addObserver: null } as unknown as BaseBuffer;
}
test('ML backlog and flush counters are included in the worker metrics scrape', async () => {
  const register = new client.Registry();
  const buffers = {
    mlMetric: buffer('mlMetric'), event: buffer('event'), profile: buffer('profile'), bot: buffer('bot'),
    session: buffer('session'), replay: buffer('replay'), group: buffer('group'), profileBackfill: buffer('profileBackfill'),
  } as unknown as Buffers;
  registerBufferMetrics(buffers, register);
  expect(buffers.mlMetric.flushObserver).not.toBeNull();
  buffers.mlMetric.flushObserver?.({ buffer: 'mlMetric', result: 'success', trigger: 'cron', totalMs: 3, rowsProcessed: 7 });
  const scrape = await register.metrics();
  expect(scrape).toContain('buffer_mlMetric_count 7');
  expect(scrape).toContain('buffer_flush_total{buffer="mlMetric",result="success",trigger="cron"} 1');
  expect(scrape).toContain('buffer_flush_rows_total{buffer="mlMetric"} 7');
});
