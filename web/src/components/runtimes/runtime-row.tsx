import { useState } from 'react';
import { DotsThree, FileText, FolderOpen, Trash } from '@phosphor-icons/react';
import { Popover } from 'radix-ui';
import { Link } from 'react-router';
import { toast } from 'sonner';

import { InstanceStatus } from '@/components/apps/instance-status';
import type { FastcgiTab } from '@/components/apps/workbench/tune-schemas';
import { canBackUpApp } from '@/components/backups/backup-sources';
import { CopyButton } from '@/components/common/copy-button';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Spinner } from '@/components/ui/spinner';
import { TableCell, TableRow } from '@/components/ui/table';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { Website } from '@/components/websites/types';
import { useConfirm } from '@/hooks/use-confirm';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import { instancePorts, instanceVersionLabel, runtimePatches } from '@/lib/apps/instances';
import type { InstalledAppInstance } from '@/lib/apps/types';
import type { DockerRow } from '@/lib/docker/resources';
import { formatTimestamp } from '@/lib/format';

export type RuntimeView = 'status' | 'logs' | 'backups' | FastcgiTab;
export type RuntimeDialog = 'edit' | 'uninstall' | 'upgrade' | 'rebuild';

const serviceActions = [
  ['start', 'apps.start'],
  ['stop', 'apps.stop'],
  ['restart', 'apps.restart'],
  ['reload', 'apps.reload'],
] as const;

interface Props {
  item: InstalledAppInstance;
  sites?: Website[];
  containers: DockerRow[];
  onView: (view: RuntimeView) => void;
  onDialog: (dialog: RuntimeDialog, release?: string) => void;
  onTerminal: (target: string, name: string) => void;
  onTask: (id: number, title: string) => void;
}

function LinkedSites({ sites }: Pick<Props, 'sites'>) {
  const { t } = useI18n();
  if (!sites) return '—';
  if (!sites.length) return '0';
  function link(site: Website) {
    return (
      <Link
        to={
          '/websites?' +
          new URLSearchParams({ configure: String(site.id), domain: site.primary_domain })
        }
        className="block max-w-48 truncate text-primary hover:underline"
        title={site.primary_domain}
      >
        {site.primary_domain}
      </Link>
    );
  }
  if (sites.length === 1) return link(sites[0]);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          size="sm"
          variant="link"
          className="px-0"
          aria-label={t('runtime.sites') + ' · ' + sites.length}
        >
          {sites.length}
          <DotsThree weight="bold" className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        {sites.map((site) => (
          <DropdownMenuItem asChild key={site.id}>
            {link(site)}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function RuntimePorts({ item }: Pick<Props, 'item'>) {
  const { t } = useI18n();
  const ports = instancePorts(item);
  const primary = item.fpm_port || Number(item.port) || ports[0];
  if (!primary) return item.fastcgi_socket ? null : '—';
  const extra = ports.filter((port) => port !== primary);
  function portValue(port: number) {
    return (
      <div key={port} className="flex items-center justify-between gap-1">
        <code>{port}</code>
        <CopyButton
          size="icon-xs"
          variant="ghost"
          label={t('common.copy') + ' · ' + port}
          text={String(port)}
        />
      </div>
    );
  }
  return (
    <div className="flex items-center gap-1">
      {portValue(primary)}
      {!!extra.length && (
        <Popover.Root>
          <Popover.Trigger asChild>
            <Button
              size="xs"
              variant="outline"
              aria-label={t('containers.configuredPorts') + ' · ' + extra.length}
            >
              +{extra.length}
            </Button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content
              align="start"
              sideOffset={4}
              className="z-50 max-h-64 overflow-auto rounded-lg border bg-popover p-2 text-sm text-popover-foreground shadow-lg"
            >
              {extra.map(portValue)}
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      )}
    </div>
  );
}

export function RuntimeRow({
  item,
  sites,
  containers,
  onView,
  onDialog,
  onTerminal,
  onTask,
}: Props) {
  const { t } = useI18n();
  const confirm = useConfirm();
  const [submitting, setSubmitting] = useState(false);
  const busy = submitting || !!item.running_task_id;
  const running = item.service_status === 'running';
  const supports = (action: string) =>
    item.runner_available && item.actions.some((a) => a.id === action);
  const services = serviceActions.filter(([id]) => supports(id));
  const images = [...new Set(containers.map(({ Image }) => Image).filter(Boolean))].join(', ');
  const canRebuild = supports('rebuild') && item.capabilities.includes('container.rebuild');
  const patch = canRebuild && runtimePatches(item).includes(item.latest_version);
  const terminals = containers.flatMap((container) =>
    container.State === 'running' && container.ID
      ? [{ id: container.ID, name: container.Names ?? container.ID.slice(0, 12) }]
      : [],
  );

  async function operate(action: string, label: string) {
    const definition = item.actions.find((a) => a.id === action);
    if (!definition || busy) return;
    if (
      definition.destructive &&
      !(await confirm({
        title: t('apps.confirmTitle', { action: label, app: item.name }),
        description: t('apps.confirmDestructive'),
        confirmText: label,
        destructive: action === 'stop',
      }))
    )
      return;
    setSubmitting(true);
    try {
      const result = await api.post<{ id: number }>(
        '/apps/installed/' + item.install_id + '/operate',
        { action },
      );
      onTask(result.id, label + ' · ' + item.name);
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <TableRow>
      <TableCell className="max-w-56">
        <div className="flex items-center gap-1">
          <button
            type="button"
            className="max-w-48 cursor-pointer truncate text-left font-medium text-primary hover:underline"
            title={item.name}
            onClick={() => onView('status')}
          >
            {item.name}
          </button>
          {item.install_dir && (
            <Button
              size="icon-xs"
              variant="ghost"
              className="shrink-0 text-muted-foreground"
              asChild
            >
              <Link
                to={'/files?' + new URLSearchParams({ path: item.install_dir })}
                title={item.install_dir}
                aria-label={t('apps.openFolder') + ' · ' + item.name}
              >
                <FolderOpen className="size-4" />
              </Link>
            </Button>
          )}
        </div>
        {item.container_name && (
          <p
            className="truncate font-mono text-xs text-muted-foreground"
            title={t('apps.containerName') + ' · ' + item.container_name}
          >
            {item.container_name}
          </p>
        )}
        {item.remark && (
          <p className="mt-1 truncate text-xs text-muted-foreground" title={item.remark}>
            {item.remark}
          </p>
        )}
      </TableCell>
      <TableCell className="max-w-52">
        <div className="flex flex-wrap items-center gap-1.5">
          <code className="text-xs">{instanceVersionLabel(item, t)}</code>
          {patch && (
            <Badge variant="info" asChild>
              <button
                type="button"
                disabled={busy}
                className="cursor-pointer hover:underline disabled:pointer-events-none disabled:opacity-50"
                onClick={() => onDialog('rebuild', item.latest_version)}
              >
                {t('apps.rebuild')} · {item.latest_version}
              </button>
            </Badge>
          )}
        </div>
        {images && (
          <p className="mt-1 truncate font-mono text-xs text-muted-foreground" title={images}>
            {images}
          </p>
        )}
      </TableCell>
      <TableCell>
        <RuntimePorts item={item} />
        {item.fastcgi_socket && (
          <div className="flex items-center gap-1">
            <Tooltip>
              <TooltipTrigger asChild>
                <code tabIndex={0} className="max-w-36 truncate text-xs text-muted-foreground">
                  {item.fastcgi_socket}
                </code>
              </TooltipTrigger>
              <TooltipContent className="max-w-80 break-all">{item.fastcgi_socket}</TooltipContent>
            </Tooltip>
            <CopyButton
              size="icon-xs"
              variant="ghost"
              label={t('common.copy') + ' · ' + t('apps.socket')}
              text={item.fastcgi_socket}
            />
          </div>
        )}
      </TableCell>
      <TableCell>
        {busy ? (
          <Badge variant="info">
            <Spinner aria-hidden />
            {t('apps.status.busy')}
          </Badge>
        ) : (
          <InstanceStatus instance={item} />
        )}
      </TableCell>
      <TableCell>
        <LinkedSites sites={sites} />
      </TableCell>
      <TableCell className="text-xs whitespace-nowrap text-muted-foreground tabular-nums">
        {item.installed_at ? formatTimestamp(item.installed_at) : '—'}
      </TableCell>
      <TableCell className="text-right">
        <div className="inline-flex items-center gap-1">
          <Button
            size="sm"
            variant="link"
            className="px-1.5"
            onClick={() => onView(item.deep_manage ? 'tune' : 'status')}
          >
            {t('containers.settings')}
          </Button>
          {item.runner_available && item.capabilities.includes('runtime.extensions') && (
            <Button
              size="sm"
              variant="link"
              className="px-1.5"
              disabled={busy}
              onClick={() => onView('extensions')}
            >
              {t('apps.tab.extensions')}
            </Button>
          )}
          <Button
            size="icon-sm"
            variant="ghost"
            className="text-primary"
            title={t('apps.openLogs')}
            aria-label={t('apps.openLogs') + ' · ' + item.name}
            disabled={!item.running_task_id && !item.deep_manage && !supports('logs')}
            onClick={() =>
              item.running_task_id ? onTask(item.running_task_id, item.name) : onView('logs')
            }
          >
            <FileText className="size-4" />
          </Button>
          {terminals.length > 1 ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  size="sm"
                  variant="link"
                  className="px-1.5"
                  disabled={busy}
                  title={t('apps.openTerminal')}
                >
                  {t('nav.terminal')}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {terminals.map(({ id, name }) => (
                  <DropdownMenuItem key={id} onSelect={() => onTerminal(id, name)}>
                    {name}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : (
            <Button
              size="sm"
              variant="link"
              className="px-1.5"
              title={t('apps.openTerminal')}
              disabled={busy || !terminals.length}
              onClick={() => onTerminal(terminals[0].id, terminals[0].name)}
            >
              {t('nav.terminal')}
            </Button>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                disabled={busy}
                title={t('common.moreActions')}
                aria-label={t('common.moreActions') + ' · ' + item.name}
              >
                <DotsThree weight="bold" className="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent className="min-w-40" align="end">
              <DropdownMenuItem disabled={!item.runner_available} onSelect={() => onDialog('edit')}>
                {t('apps.editParams')}
              </DropdownMenuItem>
              {canRebuild && (
                <DropdownMenuItem onSelect={() => onDialog('rebuild')}>
                  {t('apps.rebuild')}
                </DropdownMenuItem>
              )}
              {canBackUpApp(item) && (
                <DropdownMenuItem onSelect={() => onView('backups')}>
                  {t('bk.manageApp')}
                </DropdownMenuItem>
              )}
              {!!services.length && <DropdownMenuSeparator />}
              {services.map(([id, label]) => (
                <DropdownMenuItem
                  key={id}
                  disabled={id === 'start' ? running : id !== 'restart' && !running}
                  onSelect={() => void operate(id, t(label))}
                >
                  {t(label)}
                </DropdownMenuItem>
              ))}
              {item.deep_manage && (
                <>
                  {!!services.length && <DropdownMenuSeparator />}
                  <DropdownMenuItem onSelect={() => onView('config')}>
                    {t('apps.tab.config')}
                  </DropdownMenuItem>
                </>
              )}
              {supports('uninstall') && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem variant="destructive" onSelect={() => onDialog('uninstall')}>
                    <Trash className="size-4" />
                    {t('common.delete')}
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </TableCell>
    </TableRow>
  );
}
