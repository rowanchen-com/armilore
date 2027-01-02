import { useState } from 'react';
import { DotsThree, FileText, FolderOpen, Trash } from '@phosphor-icons/react';
import { Link } from 'react-router';
import { toast } from 'sonner';

import { InstanceStatus } from '@/components/apps/instance-status';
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
import { useConfirm } from '@/hooks/use-confirm';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import { instanceVersionLabel } from '@/lib/apps/instances';
import type { InstalledAppInstance } from '@/lib/apps/types';
import type { DockerRow } from '@/lib/docker/resources';
import { formatTimestamp } from '@/lib/format';

export type RuntimeView = 'status' | 'logs' | 'extensions' | 'tune' | 'config';
export type RuntimeDialog = 'edit' | 'uninstall' | 'upgrade' | 'rebuild';

const serviceActions = [
  ['start', 'apps.start'],
  ['stop', 'apps.stop'],
  ['restart', 'apps.restart'],
  ['reload', 'apps.reload'],
] as const;

interface Props {
  item: InstalledAppInstance;
  containers: DockerRow[];
  onView: (view: RuntimeView) => void;
  onDialog: (dialog: RuntimeDialog) => void;
  onTerminal: (target: string, name: string) => void;
  onTask: (id: number, title: string) => void;
}

export function RuntimeRow({ item, containers, onView, onDialog, onTerminal, onTask }: Props) {
  const { t } = useI18n();
  const confirm = useConfirm();
  const [submitting, setSubmitting] = useState(false);
  const busy = submitting || !!item.running_task_id;
  const running = item.service_status === 'running';
  const supports = (action: string) =>
    item.runner_available && item.actions.some((a) => a.id === action);
  const services = serviceActions.filter(([id]) => supports(id));
  const images = [...new Set(containers.map(({ Image }) => Image).filter(Boolean))].join(', ');
  const endpoint = item.fastcgi_socket || item.port;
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
      <TableCell>
        <button
          type="button"
          className="max-w-48 cursor-pointer truncate text-left font-medium text-primary hover:underline"
          title={item.name}
          onClick={() => onView('status')}
        >
          {item.name}
        </button>
      </TableCell>
      <TableCell>
        {item.install_dir ? (
          <Button size="icon-sm" variant="ghost" className="text-primary" asChild>
            <Link
              to={'/files?' + new URLSearchParams({ path: item.install_dir })}
              title={item.install_dir}
              aria-label={t('apps.openFolder') + ' · ' + item.name}
            >
              <FolderOpen className="size-4" />
            </Link>
          </Button>
        ) : (
          '—'
        )}
      </TableCell>
      <TableCell className="font-mono text-xs whitespace-nowrap">
        {instanceVersionLabel(item, t)}
      </TableCell>
      <TableCell className="max-w-48 truncate font-mono text-xs" title={images}>
        {images || '—'}
      </TableCell>
      <TableCell className="max-w-56 truncate font-mono text-xs" title={endpoint}>
        {endpoint || '—'}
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
            disabled={busy || !item.runner_available}
            onClick={() => onDialog('edit')}
          >
            {t('common.edit')}
          </Button>
          {supports('rebuild') && item.capabilities.includes('container.rebuild') && (
            <Button
              size="sm"
              variant="link"
              className="px-1.5"
              disabled={busy}
              onClick={() => onDialog('rebuild')}
            >
              {t('apps.rebuild')}
            </Button>
          )}
          {item.capabilities.includes('runtime.extensions') && (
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
          {terminals.length > 1 ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size="sm" variant="link" className="px-1.5" disabled={busy}>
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
                disabled={busy || (!services.length && !item.deep_manage && !supports('uninstall'))}
                title={t('common.moreActions')}
                aria-label={t('common.moreActions') + ' · ' + item.name}
              >
                <DotsThree weight="bold" className="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent className="min-w-40" align="end">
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
                  <DropdownMenuItem onSelect={() => onView('tune')}>
                    {t('apps.tab.tune')}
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
