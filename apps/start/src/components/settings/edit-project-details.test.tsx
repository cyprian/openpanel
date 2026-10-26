// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import EditProjectDetails from './edit-project-details';

const mocks = vi.hoisted(() => ({ mutate: vi.fn(), invalidateQueries: vi.fn() }));

vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({ invalidateQueries: mocks.invalidateQueries }),
  useMutation: () => ({ mutate: mocks.mutate, isPending: false }),
}));
vi.mock('@/integrations/trpc/react', () => ({
  handleError: vi.fn(),
  useTRPC: () => ({ project: { update: { mutationOptions: (options: unknown) => options } } }),
}));
vi.mock('@/components/animate-height', () => ({
  default: ({ children, open }: { children: React.ReactNode; open: boolean }) => open ? <div>{children}</div> : null,
}));
vi.mock('@/components/forms/tag-input', () => ({ default: () => null }));

const project: Parameters<typeof EditProjectDetails>[0]['project'] = {
  id: 'project-1',
  organizationId: 'org-1',
  name: 'Training',
  logo: null,
  clients: [],
  eventsCount: 0,
  types: ['ml'],
  filters: [],
  firstEventAt: null,
  noDataNotifiedAt: null,
  dataStoppedNotifiedAt: null,
  deleteAt: null,
  createdAt: new Date('2026-10-26'),
  updatedAt: new Date('2026-10-26'),
  domain: null,
  cors: [],
  crossDomain: false,
  allowUnsafeRevenueTracking: false,
  enableLocationLookup: false,
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderSettings(logo: string | null = null) {
  const view = render(<EditProjectDetails project={{ ...project, logo }} />);
  const upload = view.container.querySelector<HTMLInputElement>('input[type="file"]');
  if (!upload) {
    throw new Error('Project settings must include a logo file input');
  }
  return { ...view, upload };
}

describe('custom project settings after the v3 upgrade', () => {
  it('previews an uploaded logo and saves it with the location lookup toggle', async () => {
    const { upload } = renderSettings();
    const image = new File(['png'], 'logo.png', { type: 'image/png' });
    fireEvent.change(upload, { target: { files: [image] } });
    await waitFor(() => expect(screen.getByAltText('Project logo').getAttribute('src')).toBe('data:image/png;base64,cG5n'));
    fireEvent.click(screen.getByRole('checkbox', { name: /Enable location lookup API/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mocks.mutate).toHaveBeenCalledWith(expect.objectContaining({
      id: project.id,
      logo: 'data:image/png;base64,cG5n',
      enableLocationLookup: true,
      domain: null,
      cors: [],
    })));
  });

  it('accepts a logo at exactly 384 KiB, including its base64 data URL overhead', async () => {
    const { upload } = renderSettings();
    fireEvent.change(upload, { target: { files: [new File([new Uint8Array(384 * 1024)], 'boundary.jpg', { type: 'image/jpeg' })] } });
    const expectedLogo = `data:image/jpeg;base64,${'A'.repeat(4 * Math.ceil(384 * 1024 / 3))}`;
    await waitFor(() => expect(screen.getByAltText('Project logo').getAttribute('src')).toBe(expectedLogo));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mocks.mutate).toHaveBeenCalledWith(expect.objectContaining({ logo: expectedLogo })));
  });

  it('rejects unsupported and oversized logos before replacing the existing image', async () => {
    const existing = 'data:image/png;base64,cG5n';
    const { upload } = renderSettings(existing);
    fireEvent.change(upload, { target: { files: [new File(['<svg/>'], 'logo.svg', { type: 'image/svg+xml' })] } });
    expect(await screen.findByText('Use a PNG, JPG, or WebP image.')).toBeTruthy();
    expect(screen.getByAltText('Project logo').getAttribute('src')).toBe(existing);
    fireEvent.change(upload, { target: { files: [new File([new Uint8Array(384 * 1024 + 1)], 'large.png', { type: 'image/png' })] } });
    expect(await screen.findByText('Logo must be 384 KB or smaller.')).toBeTruthy();
    expect(screen.getByAltText('Project logo').getAttribute('src')).toBe(existing);
    expect(mocks.mutate).not.toHaveBeenCalled();
  });

  it('deletes a saved logo and explicitly persists null', async () => {
    renderSettings('data:image/png;base64,cG5n');
    fireEvent.click(screen.getByRole('button', { name: 'Delete logo' }));
    expect(screen.getByAltText('Project logo').getAttribute('src')).toBe('/logo.png');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mocks.mutate).toHaveBeenCalledWith(expect.objectContaining({ logo: null })));
  });
});
