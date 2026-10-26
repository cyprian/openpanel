// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Route } from '@/routes/_steps.onboarding.project';

const mocks = vi.hoisted(() => ({ mutate: vi.fn(), navigate: vi.fn() }));
vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (options: object) => options,
  redirect: vi.fn(),
  useNavigate: () => mocks.navigate,
}));
vi.mock('@tanstack/react-query', () => ({
  useQuery: () => ({ data: [] }),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  useMutation: () => ({ mutate: mocks.mutate, isPending: false }),
}));
vi.mock('@/integrations/trpc/react', () => ({
  handleError: vi.fn(),
  useTRPC: () => ({
    organization: { list: { queryOptions: vi.fn(), queryFilter: vi.fn() } },
    onboarding: { project: { mutationOptions: (options: unknown) => options } },
  }),
}));
vi.mock('@/utils/funnel-tracking', () => ({
  trackFunnel: vi.fn(),
  failureReason: vi.fn(),
  useSecondsOnStep: () => () => 0,
}));
vi.mock('@/components/animate-height', () => ({
  default: ({ children, open }: { children: React.ReactNode; open: boolean }) => open ? <div>{children}</div> : null,
}));
vi.mock('@/components/ui/combobox', () => ({ Combobox: () => null }));
vi.mock('@/components/forms/tag-input', () => ({ default: () => null }));

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

function renderOnboarding() {
  const Component = (Route as unknown as { component: () => React.ReactNode }).component;
  render(<Component />);
  fireEvent.change(screen.getByRole('textbox', { name: 'Project name' }), { target: { value: 'Training' } });
}

describe('ML onboarding tracking selection', () => {
  it('selecting ML clears every analytics tracking type before project creation', async () => {
    renderOnboarding();
    fireEvent.click(screen.getByRole('button', { name: /Website Pages/ }));
    fireEvent.click(screen.getByRole('button', { name: /App iOS/ }));
    fireEvent.click(screen.getByRole('button', { name: /Backend \/ API Server/ }));
    fireEvent.click(screen.getByRole('button', { name: /ML Tracking Experiments/ }));
    for (const label of [/Website Pages/, /App iOS/, /Backend \/ API Server/]) {
      expect(screen.getByRole('button', { name: label }).getAttribute('aria-pressed')).toBe('false');
    }
    expect(screen.getByRole('button', { name: /ML Tracking Experiments/ }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'Create project' }));
    await waitFor(() => expect(mocks.mutate).toHaveBeenCalledWith(expect.objectContaining({
      ml: true, website: false, app: false, backend: false, project: 'Training', domain: null, cors: [],
    })));
  });

  it('selecting an analytics type clears ML and retains upstream analytics combinations', async () => {
    renderOnboarding();
    fireEvent.click(screen.getByRole('button', { name: /ML Tracking Experiments/ }));
    fireEvent.click(screen.getByRole('button', { name: /App iOS/ }));
    fireEvent.click(screen.getByRole('button', { name: /Backend \/ API Server/ }));
    expect(screen.getByRole('button', { name: /ML Tracking Experiments/ }).getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: 'Create project' }));
    await waitFor(() => expect(mocks.mutate).toHaveBeenCalledWith(expect.objectContaining({ ml: false, app: true, backend: true, website: false })));
  });
});
