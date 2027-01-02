import { lazy, Suspense, type ComponentType, type ReactNode } from 'react';
import { IconContext } from '@phosphor-icons/react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router';

import { AppLayout } from '@/components/layout/app-layout';
import { AdminOnly, GuestOnly, RequireAuth } from '@/components/layout/route-guards';
import { SuspenseProgress, TopProgressBar } from '@/components/layout/top-progress-bar';
import { Toaster } from '@/components/ui/sonner';
import { getBasePath } from '@/lib/api';
import { AuthProvider } from '@/providers/auth-provider';
import { ConfirmProvider } from '@/providers/confirm-provider';
import { I18nProvider } from '@/providers/i18n-provider';
import { ThemeProvider } from '@/providers/theme-provider';

/** Route-level code splitting for pages that export a named component. */
function lazyPage<K extends string>(load: () => Promise<Record<K, ComponentType>>, name: K) {
  return lazy(async () => ({ default: (await load())[name] }));
}

import { DashboardPage } from '@/pages/dashboard-page';

const SharedFilePage=lazyPage(()=>import('@/pages/shared-file-page'),'SharedFilePage');
const LoginPage = lazyPage(() => import('@/pages/login-page'), 'LoginPage');
const AppsPage = lazyPage(() => import('@/pages/apps-page'), 'AppsPage');
const MonitorPage = lazyPage(() => import('@/pages/monitor-page'), 'MonitorPage');
const WebsitesPage = lazyPage(() => import('@/pages/websites-page'), 'WebsitesPage');
const RuntimesPage = lazyPage(() => import('@/pages/runtimes-page'), 'RuntimesPage');
const CertificatesPage = lazyPage(() => import('@/pages/certificates-page'), 'CertificatesPage');
const DatabasesPage = lazyPage(() => import('@/pages/databases-page'), 'DatabasesPage');
const ContainersPage = lazyPage(() => import('@/pages/containers-page'), 'ContainersPage');
const FilesPage = lazyPage(() => import('@/pages/files-page'), 'FilesPage');
const TerminalPage = lazyPage(() => import('@/pages/terminal-page'), 'TerminalPage');
const SchedulesPage = lazyPage(() => import('@/pages/schedules-page'), 'SchedulesPage');
const FirewallPage = lazyPage(() => import('@/pages/firewall-page'), 'FirewallPage');
const SystemPage = lazyPage(() => import('@/pages/system-page'), 'SystemPage');
const NodesPage = lazyPage(() => import('@/pages/nodes-page'), 'NodesPage');
const BackupsPage = lazyPage(() => import('@/pages/backups-page'), 'BackupsPage');
const TasksPage = lazyPage(() => import('@/pages/tasks-page'), 'TasksPage');
const LogsPage = lazyPage(() => import('@/pages/logs-page'), 'LogsPage');
const McpPage = lazyPage(() => import('@/pages/mcp-page'), 'McpPage');
const SettingsPage = lazyPage(() => import('@/pages/settings-page'), 'SettingsPage');

const admin = (page: ReactNode) => <AdminOnly>{page}</AdminOnly>;

function AppRoutes() {
  return (
    <BrowserRouter basename={getBasePath() || undefined}>
      <Routes>
        <Route
          path="/login"
          element={
            <GuestOnly>
              <Suspense fallback={<SuspenseProgress />}>
                <LoginPage />
              </Suspense>
            </GuestOnly>
          }
        />
        <Route
          path="/"
          element={
            <RequireAuth>
              <AppLayout />
            </RequireAuth>
          }
        >
          <Route index element={<DashboardPage />} />
          <Route path="apps" element={<AppsPage />} />
          <Route path="monitor" element={<MonitorPage />} />
          <Route path="websites" element={<WebsitesPage />} />
          <Route path="runtimes" element={admin(<RuntimesPage />)} />
          <Route path="certificates" element={<CertificatesPage />} />
          <Route path="databases" element={admin(<DatabasesPage />)} />
          <Route path="containers" element={admin(<ContainersPage />)} />
          <Route path="files" element={admin(<FilesPage />)} />
          <Route path="files/share" element={<SharedFilePage/>}/>
          <Route path="terminal" element={admin(<TerminalPage />)} />
          <Route path="schedules" element={admin(<SchedulesPage />)} />
          <Route path="firewall" element={admin(<FirewallPage />)} />
          <Route path="system" element={<SystemPage />} />
          <Route path="nodes" element={admin(<NodesPage />)} />
          <Route path="backups" element={admin(<BackupsPage />)} />
          <Route path="tasks" element={admin(<TasksPage />)} />
          <Route path="logs" element={admin(<LogsPage />)} />
          <Route path="mcp" element={admin(<McpPage />)} />
          <Route path="settings" element={<SettingsPage />} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  );
}

export function App() {
  return (
    <IconContext.Provider value={{ weight: 'regular', size: '1em' }}>
      <ThemeProvider>
        <AuthProvider>
          <I18nProvider>
            <ConfirmProvider>
              <TopProgressBar />
              <Toaster position="top-center" />
              <AppRoutes />
            </ConfirmProvider>
          </I18nProvider>
        </AuthProvider>
      </ThemeProvider>
    </IconContext.Provider>
  );
}
