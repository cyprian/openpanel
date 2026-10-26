import type { StatsFs } from 'node:fs';
import { afterAll, beforeAll, afterEach, describe, expect, it, mock } from 'bun:test';
const statfs = mock();
const realFs = { ...(await import('node:fs/promises')) };
mock.module('node:fs/promises', () => ({ ...realFs, statfs }));
let getDiskUsage: typeof import('./disk-usage').getDiskUsage;
beforeAll(async () => { ({ getDiskUsage } = await import('./disk-usage')); });
afterAll(() => { mock.module('node:fs/promises', () => realFs); });

function mockStats(overrides: Partial<StatsFs> = {}) {
  statfs.mockResolvedValue({
    type: 0,
    bsize: 4096,
    blocks: 1000,
    bfree: 400,
    bavail: 400,
    files: 0,
    ffree: 0,
    ...overrides,
  });
}

afterEach(() => {
  statfs.mockReset();
});

describe('getDiskUsage', () => {
  it('reads the supplied API filesystem path, including on macOS', async () => {
    mockStats();
    expect(await getDiskUsage(process.cwd())).toEqual({
      totalBytes: 4_096_000,
      usedBytes: 2_457_600,
      availableBytes: 1_638_400,
      usedPercent: 60,
    });
    expect(statfs).toHaveBeenCalledWith(process.cwd());
  });

  it('uses the configured mount and excludes Linux reserved blocks from available space', async () => {
    mockStats({ bavail: 300 });
    const usage = await getDiskUsage('/data');
    expect(statfs).toHaveBeenCalledWith('/data');
    expect(usage.availableBytes).toBe(1_228_800);
    expect(usage.usedPercent).toBe(70);
    expect(usage.usedBytes + usage.availableBytes).toBe(usage.totalBytes);
  });

  it.each([-10, 0, 1000, 1100])('bounds available blocks at %s', async (bavail) => {
    mockStats({ bavail });
    const usage = await getDiskUsage(process.cwd());
    expect(usage.usedPercent).toBeGreaterThanOrEqual(0);
    expect(usage.usedPercent).toBeLessThanOrEqual(100);
    expect(usage.usedBytes + usage.availableBytes).toBe(usage.totalBytes);
  });

  it('rejects unavailable capacity rather than reporting an empty disk', async () => {
    mockStats({ blocks: 0 });
    await expect(getDiskUsage(process.cwd())).rejects.toThrow('Disk capacity is unavailable');
  });

  it('propagates filesystem failures for the UI unavailable state', async () => {
    statfs.mockRejectedValue(new Error('Permission denied'));
    await expect(getDiskUsage(process.cwd())).rejects.toThrow('Permission denied');
  });
});
