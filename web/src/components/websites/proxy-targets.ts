import type { DaemonItem } from '@/lib/daemon-types';
import { instanceLink } from '@/lib/apps/instances';
import type { InstalledAppInstance } from '@/lib/apps/types';
import { containerPorts, portTarget, proxyPort, proxyScheme } from '@/lib/docker/ports';
import type { DockerRow } from '@/lib/docker/resources';
import { validUpstream } from './site-validation';

export type Source = 'containers' | 'apps' | 'projects';

export interface ProxyTarget {
  key: string;
  source: Source;
  name: string;
  port: number;
  scheme: 'http' | 'https';
  link: string;
  mapsTo?: string;
  projectId?: string;
  revision?: string;
}

export function containerTargets(rows: DockerRow[]): ProxyTarget[] {
  const targets: ProxyTarget[] = [];
  for (const row of rows) {
    if (row.State !== 'running') continue;
    const name = (row.Names || row.Name || row.ID || '').replace(/^\//, '');
    for (const binding of containerPorts(row.Ports || '')) {
      const port = proxyPort(binding);
      if (!port) continue;
      targets.push({
        key: `container:${row.ID || name}:${port}`,
        source: 'containers',
        name,
        port,
        scheme: proxyScheme(binding),
        link: '/containers',
        mapsTo: portTarget(binding),
      });
    }
  }
  return targets;
}

export function appTargets(rows: InstalledAppInstance[]): ProxyTarget[] {
  const targets: ProxyTarget[] = [];
  for (const app of rows) {
    if (app.service_status !== 'running' || !/^[1-9]\d{0,4}$/.test(app.port) || +app.port > 65535)
      continue;
    if (
      app.capabilities.some(
        (cap) =>
          cap.startsWith('database.') ||
          ['web.nginx', 'web.openresty', 'runtime.fastcgi'].includes(cap),
      )
    )
      continue;
    // The dashboard link can point to a public proxy. Never reuse its host,
    // credentials, path or public port as a local service address.
    const ui = app.web_ui && validUpstream(app.web_ui) ? new URL(app.web_ui) : undefined;
    if (app.group === 'database' || app.group === 'cache') continue;
    const port = Number(app.port);
    const local = ui && ['127.0.0.1', 'localhost'].includes(ui.hostname);
    const tls =
      local && Number(ui.port || (ui.protocol === 'https:' ? 443 : 80)) === port
        ? ui.protocol === 'https:'
        : port === 443;
    const name =
      app.app_name &&
      app.name !== app.package &&
      app.name.toLowerCase() !== app.app_name.toLowerCase()
        ? `${app.app_name} · ${app.name}`
        : app.app_name || app.name;
    targets.push({
      key: `app:${app.install_id}:${port}`,
      link: instanceLink(app.package, app.install_id),
      source: 'apps',
      name,
      port,
      scheme: tls ? 'https' : 'http',
    });
  }
  return targets;
}

export function projectTargets(rows: DaemonItem[]): ProxyTarget[] {
  const targets: ProxyTarget[] = [];
  for (const { name, status, project, revision } of rows) {
    if (status !== 'running' || !project) continue;
    const { port } = project.settings;
    if (!Number.isInteger(port) || port < 1 || port > 65535) continue;
    targets.push({
      key: `project:${project.id}:${port}`,
      link: '/system?tab=projects&project=' + encodeURIComponent(project.id),
      source: 'projects',
      name,
      port,
      scheme: 'http',
      projectId: project.id,
      revision,
    });
  }
  return targets;
}

// Match the literal authority, never a port in a path/query or on a remote host.
// Keep the original URL intact, including its protocol and optional path.
export function localPort(value: string): number | undefined {
  const url = value.trim();
  const match = /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::(\d+))?(?=[/?]|$)/i.exec(url);
  if (!match || !validUpstream(url)) return;
  return match[1] ? Number(match[1]) : url.startsWith('https:') ? 443 : 80;
}
