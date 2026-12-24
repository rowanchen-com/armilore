import React from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { Toaster } from 'sonner';
import { getBasePath } from '@/lib/api';
import { ThemeProvider, useTheme } from '@/contexts/ThemeContext';
import { AuthProvider, useAuth } from '@/contexts/AuthContext';
import { MainLayout } from '@/components/Layout';
import { LoginPage } from '@/pages/LoginPage';
import { DashboardPage } from '@/pages/DashboardPage';
import { AppsPage } from '@/pages/AppsPage';
import { MonitorPage } from '@/pages/MonitorPage';
import { WebsitesPage } from '@/pages/WebsitesPage';
import { CapabilityPage } from '@/pages/CapabilityPage';
import { FilesPage } from '@/pages/FilesPage';
import { TerminalPage } from '@/pages/TerminalPage';
import {
  BackupsPage,
  ContainersPage,
  FirewallPage,
  LogsPage,
  NodesPage,
  SchedulesPage,
  SystemPage,
  TasksPage,
} from '@/pages/OpsPages';
import { McpPage } from '@/pages/McpPage';
import { SettingsPage } from '@/pages/SettingsPage';

function RequireAuth({ children }: { children: React.ReactNode }) {
  const { session, loading } = useAuth();
  if (loading) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-[var(--ar-bg)] text-[var(--ar-text-muted)] text-[14px]">
        Armilore...
      </div>
    );
  }
  if (!session) {
    return <Navigate to="/login" replace />;
  }
  return <>{children}</>;
}

function GuestOnly({ children }: { children: React.ReactNode }) {
  const { session, loading } = useAuth();
  if (loading) return null;
  if (session) return <Navigate to="/" replace />;
  return <>{children}</>;
}

/** Route gate for admin-only pages; non-admin users are sent back to the dashboard. */
function AdminOnly({ children }: { children: React.ReactNode }) {
  const { session } = useAuth();
  if (session?.user.role !== 'admin') {
    return <Navigate to="/" replace />;
  }
  return <>{children}</>;
}

function AppRoutes() {
  const { dark } = useTheme();
  const basename = getBasePath();

  return (
    <>
      <Toaster theme={dark ? 'dark' : 'light'} position="top-right" richColors />
      <BrowserRouter basename={basename}>
        <Routes>
          <Route
            path="/login"
            element={
              <GuestOnly>
                <LoginPage />
              </GuestOnly>
            }
          />
          <Route
            path="/"
            element={
              <RequireAuth>
                <MainLayout />
              </RequireAuth>
            }
          >
            <Route index element={<DashboardPage />} />
            <Route path="apps" element={<AppsPage />} />
            <Route path="monitor" element={<MonitorPage />} />
            <Route path="websites" element={<WebsitesPage />} />
            <Route path="runtimes" element={<CapabilityPage mode="runtimes" />} />
            <Route
              path="databases"
              element={
                <AdminOnly>
                  <CapabilityPage mode="databases" />
                </AdminOnly>
              }
            />
            <Route
              path="containers"
              element={
                <AdminOnly>
                  <ContainersPage />
                </AdminOnly>
              }
            />
            <Route
              path="files"
              element={
                <AdminOnly>
                  <FilesPage />
                </AdminOnly>
              }
            />
            <Route
              path="terminal"
              element={
                <AdminOnly>
                  <TerminalPage />
                </AdminOnly>
              }
            />
            <Route
              path="schedules"
              element={
                <AdminOnly>
                  <SchedulesPage />
                </AdminOnly>
              }
            />
            <Route
              path="firewall"
              element={
                <AdminOnly>
                  <FirewallPage />
                </AdminOnly>
              }
            />
            <Route path="system" element={<SystemPage />} />
            <Route
              path="nodes"
              element={
                <AdminOnly>
                  <NodesPage />
                </AdminOnly>
              }
            />
            <Route
              path="backups"
              element={
                <AdminOnly>
                  <BackupsPage />
                </AdminOnly>
              }
            />
            <Route
              path="tasks"
              element={
                <AdminOnly>
                  <TasksPage />
                </AdminOnly>
              }
            />
            <Route
              path="logs"
              element={
                <AdminOnly>
                  <LogsPage />
                </AdminOnly>
              }
            />
            <Route
              path="mcp"
              element={
                <AdminOnly>
                  <McpPage />
                </AdminOnly>
              }
            />
            <Route path="settings" element={<SettingsPage />} />
          </Route>
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </BrowserRouter>
    </>
  );
}

export default function App() {
  return (
    <ThemeProvider>
      <AuthProvider>
        <AppRoutes />
      </AuthProvider>
    </ThemeProvider>
  );
}
