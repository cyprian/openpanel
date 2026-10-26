// @vitest-environment jsdom
import { zChatLaunchHint } from '@openpanel/core/modules/assistant/assistant.constants';
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useMlPageContext, useRangePageContext } from './use-page-context-helpers';

const mocks = vi.hoisted(() => ({ context: vi.fn() }));
vi.mock('@/contexts/page-context', () => ({ usePageContext: mocks.context }));
vi.mock('@/components/overview/useOverviewOptions', () => ({
  useOverviewOptions: () => ({ range: '7d', startDate: null, endDate: null, interval: 'day' }),
}));

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe('ML chat launch context after the v3 upgrade', () => {
  it('retains the active run and experiment in the accepted assistant hint', () => {
    renderHook(() => useMlPageContext('mlRun', { mlProjectId: 'experiment', runId: 'run' }, { metric: 'loss' }));
    const hint = mocks.context.mock.calls[0]?.[0];
    expect(zChatLaunchHint.parse(hint)).toMatchObject({
      page: 'mlRun', mlProjectId: 'experiment', runId: 'run', mlSummary: '{"metric":"loss"}',
    });
  });

  it('keeps comparison context inside the assistant request size limits', () => {
    const runIds = Array.from({ length: 105 }, (_, index) => `run-${index}`);
    renderHook(() => useMlPageContext('mlCompare', { runIds }, { value: 'x'.repeat(9000) }));
    const hint = mocks.context.mock.calls[0]?.[0];
    expect(hint.runIds).toEqual(runIds.slice(0, 100));
    expect(hint.mlSummary.length).toBeLessThanOrEqual(8000);
    expect(zChatLaunchHint.safeParse(hint).success).toBe(true);
  });

  it('accepts ML page hints while rejecting excessive entity identifiers', () => {
    for (const page of ['mlProjects', 'mlProject', 'mlRuns', 'mlRun', 'mlCompare']) {
      expect(zChatLaunchHint.safeParse({ page }).success).toBe(true);
    }
    expect(zChatLaunchHint.safeParse({ page: 'mlRun', runId: 'x'.repeat(129) }).success).toBe(false);
    expect(zChatLaunchHint.safeParse({ page: 'mlCompare', runIds: Array(101).fill('run') }).success).toBe(false);
  });

  it('preserves upstream analytics range hints', () => {
    renderHook(() => useRangePageContext('overview'));
    expect(mocks.context).toHaveBeenCalledWith({ page: 'overview', range: '7d', startDate: undefined, endDate: undefined, interval: 'day' });
  });
});
