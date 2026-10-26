const REPORT_SHORTCUT_KEY = 'i';
import { ProjectLink } from '@/components/links';
import { useAppParams } from '@/hooks/use-app-params';
import type { IServiceDashboards } from '@openpanel/core';
import { useNavigate } from '@tanstack/react-router';
import { AnimatePresence, motion } from 'framer-motion';
import {
  BellIcon,
  ChartLineIcon,
  WorkflowIcon,
  BookOpenIcon,
  Building2Icon,
  ChevronDownIcon,
  CogIcon,
  GanttChartIcon,
  Globe2Icon,
  GridIcon,
  LayersIcon,
  LayoutDashboardIcon,
  LayoutPanelTopIcon,
  BrainCircuitIcon,
  PlusIcon,
  SearchIcon,
  SparklesIcon,
  TargetIcon,
  TrendingUpDownIcon,
  UndoDotIcon,
  UserCircleIcon,
  UsersIcon,
  WallpaperIcon,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { SidebarLink, SidebarIcon, sidebarItemClassName } from './sidebar-link';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from './ui/dropdown-menu';
import { useChatLaunch } from '@/components/chat/chat-launch';

import { pushModal } from '@/modals';
import { cn } from '@/utils/cn';

interface SidebarProjectMenuProps {
  dashboards: IServiceDashboards;
  isMlProject?: boolean;
}

export default function SidebarProjectMenu({
  dashboards,
  isMlProject = false,
}: SidebarProjectMenuProps) {
  if (isMlProject) {
    return (
      <>
        <SidebarChatButton />
        <div className="mb-2 font-medium text-muted-foreground text-sm">
          Experiments
        </div>
        <SidebarLink href={'/ml'} icon={BrainCircuitIcon} label="ML Projects" />
        <SidebarLink href={'/ml/runs'} icon={ChartLineIcon} label="Runs" />
        <SidebarLink href={'/ml/docs'} icon={BookOpenIcon} label="Docs" />
        <div className="mt-4 mb-2 font-medium text-muted-foreground text-sm">
          Manage
        </div>
        <SidebarLink
          exact={false}
          href={'/settings'}
          icon={CogIcon}
          label="Settings"
        />
        <SidebarLink
          exact={false}
          href={'/notifications'}
          icon={BellIcon}
          label="Notifications"
        />
        <SidebarLink
          exact={false}
          href={'/integrations'}
          icon={WorkflowIcon}
          label="Integrations"
        />
        <SidebarLink href={'..'} icon={UndoDotIcon} label="Back to workspace" />
      </>
    );
  }

  return (
    <>
      <SidebarChatButton />
      <div className="mb-2 font-medium text-muted-foreground text-sm">
        Analytics
      </div>
      <SidebarLink href={'/'} icon={WallpaperIcon} label="Overview" />
      <SidebarLink
        href={'/dashboards'}
        icon={LayoutPanelTopIcon}
        label="Dashboards"
      />
      <SidebarLink
        href={'/insights'}
        icon={TrendingUpDownIcon}
        label="Insights"
      />
      <SidebarLink href={'/pages'} icon={LayersIcon} label="Pages" />
      <SidebarLink href={'/seo'} icon={SearchIcon} label="SEO" />
      <SidebarLink href={'/realtime'} icon={Globe2Icon} label="Realtime" />
      <SidebarLink href={'/events'} icon={GanttChartIcon} label="Events" />
      <SidebarLink href={'/sessions'} icon={UsersIcon} label="Sessions" />
      <SidebarLink href={'/profiles'} icon={UserCircleIcon} label="Profiles" />
      <SidebarLink href={'/groups'} icon={Building2Icon} label="Groups" />
      <SidebarLink href={'/cohorts'} icon={TargetIcon} label="Cohorts" />
      <div className="mt-4 mb-2 font-medium text-muted-foreground text-sm">
        Manage
      </div>
      <SidebarLink
        exact={false}
        href={'/settings'}
        icon={CogIcon}
        label="Settings"
      />
      <SidebarLink href={'/references'} icon={GridIcon} label="References" />
      <SidebarLink
        exact={false}
        href={'/notifications'}
        icon={BellIcon}
        label="Notifications"
      />
      <SidebarLink
        exact={false}
        href={'/integrations'}
        icon={WorkflowIcon}
        label="Integrations"
      />
      <SidebarLink href={'..'} icon={UndoDotIcon} label="Back to workspace" />
    </>
  );
}

export function ActionCTAButton() {
  const navigate = useNavigate();
  const launchChat = useChatLaunch();

  const ACTIONS = [
    {
      label: 'Create report',
      icon: ChartLineIcon,
      onClick: () =>
        navigate({
          to: '/$organizationId/$projectId/reports',
          from: '/$organizationId/$projectId',
        }),
    },
    {
      label: 'Create reference',
      icon: BookOpenIcon,
      onClick: () => pushModal('AddReference'),
    },
    {
      label: 'Ask AI',
      icon: SparklesIcon,
      onClick: () => launchChat(),
    },
    {
      label: 'Create dashboard',
      icon: LayoutDashboardIcon,
      onClick: () => pushModal('AddDashboard'),
    },
    {
      label: 'Create notification rule',
      icon: BellIcon,
      onClick: () =>
        navigate({
          to: '/$organizationId/$projectId/notifications/rules',
          from: '/$organizationId/$projectId',
        }),
    },
  ];

  const [currentActionIndex, setCurrentActionIndex] = useState(0);

  useEffect(() => {
    const interval = setInterval(() => {
      setCurrentActionIndex((prevIndex) => {
        const nextIndex = (prevIndex + 1) % ACTIONS.length;
        if (nextIndex === 0 && prevIndex !== 0) {
          clearInterval(interval);
          return 0;
        }
        return nextIndex;
      });
    }, 2000);

    return () => clearInterval(interval);
  }, []);

  return (
    <div className="mb-2">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className={cn(
              'group flex w-full items-center gap-2 rounded-md border border-border bg-def-200 px-3 py-2 text-left',
              'text-[13px] font-medium text-foreground',
              'transition-colors hover:bg-def-300',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
            )}
          >
            <PlusIcon className="size-5 shrink-0" />
            <div className="relative flex h-5 flex-1 items-center overflow-hidden">
              <AnimatePresence mode="popLayout">
                <motion.span
                  animate={{ y: 0, opacity: 1 }}
                  className="absolute whitespace-nowrap"
                  exit={{ y: -16, opacity: 0 }}
                  initial={{ y: 16, opacity: 0 }}
                  key={currentActionIndex}
                  transition={{
                    type: 'spring',
                    stiffness: 300,
                    damping: 25,
                    duration: 0.3,
                  }}
                >
                  {ACTIONS[currentActionIndex].label}
                </motion.span>
              </AnimatePresence>
            </div>
            <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground transition-transform group-data-[state=open]:rotate-180" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-56">
          {ACTIONS.map((action) => (
            <DropdownMenuItem
              className="cursor-pointer"
              key={action.label}
              onClick={action.onClick}
            >
              <action.icon className="mr-2 size-4" />
              {action.label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

function isShortcut(event: KeyboardEvent, key: string) {
  return (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === key;
}

function SidebarKbd({ children }: { children: React.ReactNode }) {
  return (
    <kbd className="rounded border border-border bg-def-200 px-1.5 py-0.5 font-mono text-2xs text-muted-foreground">
      {children}
    </kbd>
  );
}

function SidebarReportLink() {
  const navigate = useNavigate();
  const { organizationId, projectId } = useAppParams();

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (!isShortcut(event, REPORT_SHORTCUT_KEY)) {
        return;
      }
      event.preventDefault();
      navigate({
        to: '/$organizationId/$projectId/reports',
        params: { organizationId, projectId },
      });
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [navigate, organizationId, projectId]);

  return (
    <ProjectLink className={sidebarItemClassName} href="/reports">
      <SidebarIcon icon={ChartLineIcon} />
      <div className="flex-1 truncate">Report</div>
      <SidebarKbd>⌘I</SidebarKbd>
    </ProjectLink>
  );
}

function SidebarChatButton() {
  const launchChat = useChatLaunch();
  return (
    <button
      className={cn(sidebarItemClassName, 'w-full text-left')}
      onClick={() => launchChat()}
      type="button"
    >
      <SidebarIcon icon={SparklesIcon} />
      <div className="flex-1 truncate">Chat</div>
      <SidebarKbd>⌘J</SidebarKbd>
    </button>
  );
}
