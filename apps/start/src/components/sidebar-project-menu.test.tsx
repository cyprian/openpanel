// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import SidebarProjectMenu from './sidebar-project-menu';

const mocks = vi.hoisted(() => ({ launchChat: vi.fn() }));

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }));
vi.mock('@/hooks/use-app-params', () => ({
  useAppParams: () => ({ organizationId: 'org', projectId: 'project' }),
}));
vi.mock('@/components/chat/chat-launch', () => ({ useChatLaunch: () => mocks.launchChat }));
vi.mock('@/components/links', () => ({
  ProjectLink: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a>,
}));
vi.mock('./sidebar-link', () => ({
  SidebarLink: ({ href, label }: { href: string; label: string }) => <a href={href}>{label}</a>,
  SidebarIcon: () => null,
  SidebarSectionLabel: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
  sidebarItemClassName: '',
}));
vi.mock('@/modals', () => ({ pushModal: vi.fn() }));

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe('project integration navigation after upstream sync', () => {
  it('keeps Slack setup reachable from an ML project after integrations move to project scope', () => {
    render(<SidebarProjectMenu dashboards={[]} isMlProject />);
    expect(screen.getByRole('link', { name: 'Integrations' }).getAttribute('href')).toBe('/integrations');
    expect(screen.getByRole('link', { name: 'ML Projects' }).getAttribute('href')).toBe('/ml');
    expect(screen.getByRole('link', { name: 'Runs' }).getAttribute('href')).toBe('/ml/runs');
    expect(screen.getByRole('link', { name: 'Docs' }).getAttribute('href')).toBe('/ml/docs');
    expect(screen.queryByRole('link', { name: 'Overview' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Chat/ }));
    expect(mocks.launchChat).toHaveBeenCalledOnce();
  });

  it('exposes integrations in the analytics project menu too', () => {
    render(<SidebarProjectMenu dashboards={[]} />);
    expect(screen.getByRole('link', { name: 'Integrations' }).getAttribute('href')).toBe('/integrations');
    expect(screen.getByRole('link', { name: 'Overview' })).toBeTruthy();
  });
});
