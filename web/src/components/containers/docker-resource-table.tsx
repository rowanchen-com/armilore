import { useEffect, useRef, type ReactElement } from 'react';
import { NativeInput } from '@/components/ui/native-input';
import { Spinner } from '@/components/ui/spinner';
import { ContainerStatus } from './container-status';
import type { useDockerTask } from './use-docker-task';
import { taskAction } from '@/lib/tasks/actions';
import {
  CaretDown,
  DotsThree as Ellipsis,
  ArrowDown,
  ArrowUp,
  ArrowsDownUp,
} from '@phosphor-icons/react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/hooks/use-i18n';
import type { DockerRow as Row, DockerResource } from '@/lib/docker/resources';
import type { Command } from './use-docker-actions';
import { columns, resourceName, type CellTools, type ResourceSort } from './docker-resource-cells';
import type { MessageKey } from '@/lib/i18n';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
  DropdownMenuItem,
} from '@/components/ui/dropdown-menu';
import {
  Table,
  TableHeader,
  TableHead,
  TableRow,
  TableBody,
  TableCell,
} from '@/components/ui/table';

function CommandMenu({
  commands,
  onMenu,
  children,
  blocked,
}: {
  commands: Command[];
  onMenu: (open: boolean) => void;
  children: ReactElement;
  blocked: boolean;
}) {
  const open = useRef(false);
  useEffect(
    () => () => {
      // A task can replace the trigger before Radix sends the close event.
      if (open.current) onMenu(false);
    },
    [onMenu],
  );
  return (
    <DropdownMenu
      onOpenChange={(value) => {
        open.current = value;
        onMenu(value);
      }}
    >
      <DropdownMenuTrigger asChild>{children}</DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {commands.map((cmd) => (
          <DropdownMenuItem
            key={cmd.label}
            disabled={blocked && !cmd.detail}
            variant={cmd.danger ? 'destructive' : 'default'}
            onSelect={() => cmd.run()}
          >
            {cmd.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function DockerResourceTable({
  tab,
  visible,
  clearFilter,
  disabled,
  active,
  actions,
  onMenu,
  tools,
  sort,
  changeSort,
  hidden,
  checkItems,
  selectedIds,
}: {
  tab: DockerResource;
  visible: Row[];
  clearFilter?: () => void;
  disabled: boolean;
  active: ReturnType<typeof useDockerTask>['active'];
  actions: (row: Row, name: string) => Command[];
  onMenu: (open: boolean) => void;
  tools: CellTools;
  sort?: ResourceSort;
  changeSort: (sort?: ResourceSort) => void;
  hidden?: Set<MessageKey>;
  checkItems?: (ids: string[], value: boolean) => void;
  selectedIds: Set<string>;
}) {
  const { t } = useI18n();
  const selectable = !!checkItems;
  const bulkBlocked = !!active || disabled;
  const fields = columns[tab].filter(({ key }) => !hidden?.has(key));
  const pageIds = visible.flatMap((row) => (row.ID && !row.Protected ? [row.ID] : []));
  const pageChecked = pageIds.filter((id) => selectedIds.has(id)).length;

  return (
    <Table data-docker={tab}>
      <TableHeader>
        <TableRow>
          {selectable && (
            <TableHead data-cell="select" className="w-10">
              <NativeInput
                type="checkbox"
                aria-label={t('dk.selectPage')}
                className="size-4 cursor-pointer accent-primary"
                disabled={!pageIds.length || bulkBlocked}
                ref={(el) => {
                  if (el) el.indeterminate = pageChecked > 0 && pageChecked < pageIds.length;
                }}
                checked={pageIds.length > 0 && pageChecked === pageIds.length}
                onChange={(e) => checkItems(pageIds, e.target.checked)}
              />
            </TableHead>
          )}
          {fields.map(({ key, order }) => {
            if (!order)
              return (
                <TableHead data-cell="label" key={key}>
                  {t(key)}
                </TableHead>
              );
            const active = sort?.key === key;
            const Icon = active ? (sort.descending ? ArrowDown : ArrowUp) : ArrowsDownUp;
            return (
              <TableHead
                key={key}
                aria-sort={active ? (sort.descending ? 'descending' : 'ascending') : 'none'}
              >
                <button
                  type="button"
                  className="inline-flex cursor-pointer items-center gap-1 hover:text-primary focus-visible:outline-2 focus-visible:outline-ring"
                  onClick={() =>
                    changeSort(active && sort.descending ? undefined : { key, descending: active })
                  }
                >
                  {t(key)}
                  <Icon aria-hidden className={active ? 'size-3.5 text-primary' : 'size-3.5'} />
                </button>
              </TableHead>
            );
          })}
          <TableHead data-cell="label" className="text-right">
            {t('common.actions')}
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {!visible.length && (
          <TableRow>
            <TableCell
              colSpan={fields.length + (selectable ? 2 : 1)}
              className="py-12 text-center text-muted-foreground"
            >
              {clearFilter ? (
                <div className="flex flex-wrap items-center justify-center gap-3">
                  <span>{t('containers.noMatches')}</span>
                  <Button size="sm" variant="outline" onClick={clearFilter}>
                    {t('containers.clearFilters')}
                  </Button>
                </div>
              ) : (
                t('common.empty')
              )}
            </TableCell>
          </TableRow>
        )}
        {visible.map((row) => {
          const name = resourceName(row, tab);
          const available = actions(row, name);
          const lifecycle = available.filter((cmd) => cmd.lifecycle);
          const cmds = available.filter((cmd) => !cmd.lifecycle);
          const busy = active && tab === 'containers' && row.ID && active.ids.has(row.ID);
          const blocked = disabled || !!busy || (!!active && !active.rows);
          const inline = tab === 'containers' ? 3 : 2;
          const inspect = !disabled
            ? cmds.find(
                (cmd) =>
                  cmd.detail === 'inspect' ||
                  cmd.detail === 'image' ||
                  cmd.detail === 'network' ||
                  cmd.detail === 'volume',
              )?.run
            : undefined;
          const statusControl = busy ? (
            <Badge variant="info" className="max-w-full" role="status">
              <Spinner aria-hidden className="size-3.5" />
              <span className="truncate">
                {taskAction(active.rows?.get(row.ID!) ?? active.action, t)}
              </span>
            </Badge>
          ) : lifecycle.length ? (
            <CommandMenu commands={lifecycle} onMenu={onMenu} blocked={blocked}>
              <button
                type="button"
                disabled={blocked}
                className="inline-flex max-w-full items-center rounded-[6px] align-middle outline-none transition-shadow enabled:cursor-pointer enabled:hover:ring-2 enabled:hover:ring-primary/15 focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:ring-2 data-[state=open]:ring-primary/20"
              >
                <span className="sr-only">
                  {name} · {t('common.actions')} ·{' '}
                </span>
                <ContainerStatus row={row} t={t}>
                  <CaretDown aria-hidden weight="bold" />
                </ContainerStatus>
              </button>
            </CommandMenu>
          ) : undefined;
          const cellTools = { ...tools, inspect, statusControl };
          return (
            <TableRow
              key={name + '-' + (row.ID || '')}
              data-state={row.ID && selectedIds.has(row.ID) ? 'selected' : undefined}
            >
              {selectable && (
                <TableCell data-cell="select">
                  <NativeInput
                    type="checkbox"
                    className="size-4 cursor-pointer accent-primary"
                    aria-label={name}
                    disabled={!row.ID || blocked || row.Protected}
                    checked={selectedIds.has(row.ID || '')}
                    onChange={(e) => {
                      if (row.ID) checkItems([row.ID], e.target.checked);
                    }}
                  />
                </TableCell>
              )}
              {fields.map(({ key, render, className }, index) => (
                <TableCell
                  key={key}
                  data-cell={
                    index === 0 ? 'identity' : key === 'common.status' ? 'status' : 'field'
                  }
                  data-label={t(key)}
                  className={className}
                >
                  {render(row, name, t, cellTools)}
                </TableCell>
              ))}
              <TableCell data-cell="actions" className="text-right">
                <div className="inline-flex items-center gap-1.5">
                  {!cmds.length
                    ? '—'
                    : cmds.slice(0, inline).map((cmd) => (
                        <Button
                          variant={cmd.danger ? 'ghost' : 'outline'}
                          className={cmd.danger ? 'text-destructive' : ''}
                          size="sm"
                          disabled={disabled || (blocked && !cmd.detail)}
                          key={cmd.label}
                          onClick={cmd.run}
                        >
                          {cmd.label}
                        </Button>
                      ))}
                  {cmds.length > inline && (
                    <CommandMenu commands={cmds.slice(inline)} onMenu={onMenu} blocked={blocked}>
                      <Button
                        variant="ghost"
                        disabled={
                          disabled || (blocked && !cmds.slice(inline).some((cmd) => cmd.detail))
                        }
                        size="icon-sm"
                        aria-label={t('common.menu') + ' · ' + name}
                      >
                        <Ellipsis weight="regular" />
                      </Button>
                    </CommandMenu>
                  )}
                </div>
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
