import {
  Archive,
  Code as Code2,
  Copy,
  PencilSimple,
  ArrowsClockwise as RefreshCw,
  Scroll,
  SlidersHorizontal,
  Trash as Trash2,
} from '@phosphor-icons/react';
import { Link } from 'react-router';
import { ActionMenu } from '@/components/common/action-menu';
import { StatusBadge } from '@/components/common/status-badge';
import { TablePagination } from '@/components/common/table-pagination';
import { NativeInput } from '@/components/ui/native-input';
import { DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useI18n } from '@/hooks/use-i18n';
import type { useTablePage } from '@/hooks/use-table-page';
import { formatTimestamp } from '@/lib/format';
import type { useSiteBatches } from './batch/use-site-batches';
import { siteEndpoints } from './site-bindings';
import { SiteCloneRow } from './site-clone-row';
import type { SiteDetail } from './site-detail-dialog';
import { SiteCertificate, SiteDomainCell, SiteTypeCell } from './site-table-cells';
import type { CertItem, Website } from './types';
import type { useSiteActions } from './use-site-actions';
import type { useSiteClones } from './use-site-clones';

interface Props {
  page: ReturnType<typeof useTablePage<Website>>;
  batches: ReturnType<typeof useSiteBatches>;
  clones: ReturnType<typeof useSiteClones>;
  actions: ReturnType<typeof useSiteActions>;
  groupNames: ReadonlyMap<number, string>;
  certs: CertItem[];
  elapsed: number;
  isAdmin: boolean;
  loading: boolean;
  loadError: string;
  filtering: boolean;
  resetFilters: () => void;
  reload: () => Promise<void>;
  onGroup: (id: number) => void;
  onEdit: (site: Website) => void;
  onDetail: (detail: SiteDetail) => void;
  onExpiry: (site: Website) => void;
  onConfigure: (site: Website, tls: boolean) => void;
  onClone: (site: Website) => void;
  onLogs: (site: Website) => void;
}

export function SiteTable({
  page,
  batches,
  clones,
  actions,
  groupNames,
  certs,
  elapsed,
  isAdmin,
  loading,
  loadError,
  filtering,
  resetFilters,
  reload,
  onGroup,
  onEdit,
  onDetail,
  onExpiry,
  onConfigure,
  onClone,
  onLogs,
}: Props) {
  const { t } = useI18n();
  const certById = new Map(certs.map((c) => [c.id, c]));
  const activity = isAdmin ? [...clones.running, ...clones.issues] : [];
  const selected = batches.selected.length;
  const selectedHere = page.rows.filter((site) => batches.picked.has(site.id)).length;
  return (
    <>
      {clones.loadError && isAdmin && (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 px-3.5 py-2 text-xs text-destructive"
        >
          {clones.loadError}
          <Button size="sm" variant="outline" onClick={clones.refresh}>
            {t('common.refresh')}
          </Button>
        </div>
      )}
      <Table>
        <TableHeader>
          <TableRow>
            {isAdmin && (
              <TableHead className="w-10">
                <NativeInput
                  type="checkbox"
                  className="size-4 align-middle accent-primary"
                  aria-label={t('common.selectPage')}
                  title={t('common.selectPage')}
                  ref={(element) => {
                    if (element)
                      element.indeterminate = selectedHere > 0 && selectedHere < page.rows.length;
                  }}
                  checked={selectedHere > 0 && selectedHere === page.rows.length}
                  disabled={!page.rows.length || (selected >= 100 && !selectedHere)}
                  onChange={(e) => batches.selectPage(page.rows, e.currentTarget.checked)}
                />
              </TableHead>
            )}
            <TableHead>{t('web.domain')}</TableHead>
            <TableHead>{t('web.type')}</TableHead>
            <TableHead>{t('web.directory')}</TableHead>
            <TableHead>{t('common.status')}</TableHead>
            <TableHead>{t('common.protocol')}</TableHead>
            <TableHead>{t('web.siteExpiry')}</TableHead>
            <TableHead>{t('web.certExpiry')}</TableHead>
            <TableHead>{t('web.remark')}</TableHead>
            <TableHead className="text-right">{t('common.actions')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {activity.map((task) => (
            <SiteCloneRow
              key={'clone-' + task.id}
              task={task}
              showLog={clones.showLog}
              dismiss={clones.dismiss}
            />
          ))}
          {page.rows.length === 0 && !activity.length && !loadError ? (
            <TableRow>
              <TableCell
                colSpan={isAdmin ? 10 : 9}
                className="py-10 text-center text-muted-foreground"
              >
                {t(loading ? 'common.loading' : filtering ? 'common.noResults' : 'common.empty')}
                {!loading && filtering && (
                  <Button variant="link" onClick={resetFilters}>
                    {t('common.clearFilters')}
                  </Button>
                )}
              </TableCell>
            </TableRow>
          ) : (
            page.rows.map((s) => {
              const expired = s.expires_at > 0 && s.expires_at <= s.server_time + elapsed;
              const endpoint = siteEndpoints(s);
              const stream = s.site_type === 'stream';
              const directory =
                ['static', 'php'].includes(s.site_type) ||
                (s.site_type === 'proxy' && !!s.spec?.root);
              const protocol = stream ? (s.spec?.stream_udp ? 'UDP' : 'TCP') : endpoint.protocol;
              const action = actions.busySites.get(s.id);
              const locked = !!action || batches.busyIds.has(s.id);
              const applyingThis = action === 'apply';
              const togglingThis = action === 'toggle';
              const picked = batches.picked.has(s.id);
              return (
                <TableRow key={s.id} data-state={picked ? 'selected' : undefined}>
                  {isAdmin && (
                    <TableCell>
                      <NativeInput
                        type="checkbox"
                        className="size-4 align-middle accent-primary"
                        aria-label={s.primary_domain}
                        checked={picked}
                        disabled={!picked && selected >= 100}
                        onChange={(e) => batches.select(s.id, e.currentTarget.checked)}
                      />
                    </TableCell>
                  )}
                  <SiteDomainCell
                    site={s}
                    endpoint={endpoint}
                    groupNames={groupNames}
                    isAdmin={isAdmin}
                    locked={locked}
                    reload={reload}
                    onRemark={() => onDetail({ site: s, action: 'remark' })}
                    onGroup={(id) => {
                      batches.selectAll(false);
                      page.first();
                      onGroup(id);
                    }}
                  />
                  <SiteTypeCell site={s} isAdmin={isAdmin} />
                  <TableCell>
                    {!directory ? (
                      '—'
                    ) : isAdmin ? (
                      <Link
                        className="block max-w-48 truncate font-mono text-xs text-(--link) hover:underline"
                        title={s.document_root}
                        to={'/files?path=' + encodeURIComponent(s.document_root)}
                      >
                        {s.document_root}
                      </Link>
                    ) : (
                      <span className="block max-w-48 truncate" title={s.document_root}>
                        {s.document_root}
                      </span>
                    )}
                  </TableCell>
                  <TableCell>
                    <button
                      type="button"
                      className="inline-flex items-center rounded-[6px] align-middle enabled:cursor-pointer enabled:hover:ring-2 enabled:hover:ring-primary/30"
                      role="switch"
                      aria-checked={s.enabled}
                      aria-label={s.primary_domain}
                      title={
                        s.applied_at
                          ? t('web.appliedAt') + ' ' + formatTimestamp(s.applied_at)
                          : undefined
                      }
                      disabled={!isAdmin || locked}
                      aria-busy={togglingThis}
                      onClick={() => void actions.toggle(s, !s.enabled)}
                    >
                      {togglingThis ? (
                        <Badge variant="info">
                          <Spinner aria-hidden className="size-3.5" />
                          {t(s.enabled ? 'common.enabled' : 'common.disabled')}
                        </Badge>
                      ) : (
                        <StatusBadge status={s.enabled ? 'enabled' : 'disabled'} />
                      )}
                    </button>
                  </TableCell>
                  <TableCell>
                    <span title={stream ? s.spec?.stream_ports?.join(', ') : endpoint.ports}>
                      {protocol}
                    </span>
                  </TableCell>
                  <TableCell>
                    <button
                      type="button"
                      className="text-left text-sm tabular-nums enabled:cursor-pointer enabled:hover:text-primary enabled:hover:underline data-[expired=true]:text-destructive"
                      disabled={!isAdmin || locked}
                      data-expired={expired}
                      title={s.expires_at ? formatTimestamp(s.expires_at) : t('mon.setDeadline')}
                      onClick={() => onExpiry(s)}
                    >
                      {s.expires_at > 0
                        ? formatTimestamp(s.expires_at).slice(0, 10)
                        : t('set.noExpiry')}
                    </button>
                  </TableCell>
                  <TableCell>
                    {stream ? (
                      '—'
                    ) : (
                      <button
                        type="button"
                        disabled={!isAdmin || locked}
                        className="inline-flex items-center rounded-[6px] align-middle enabled:cursor-pointer enabled:hover:ring-2 enabled:hover:ring-primary/25"
                        aria-label={t('web.cert') + ' · ' + s.primary_domain}
                        onClick={() => onConfigure(s, true)}
                      >
                        {s.spec?.certificate_id ? (
                          <SiteCertificate
                            site={s}
                            cert={certById.get(s.spec.certificate_id)}
                            elapsed={elapsed}
                          />
                        ) : (
                          <Badge variant="outline">{t('web.noCert')}</Badge>
                        )}
                      </button>
                    )}
                  </TableCell>
                  <TableCell>
                    <button
                      type="button"
                      disabled={!isAdmin || locked}
                      title={s.remark}
                      aria-label={t('web.remark') + ' · ' + s.primary_domain}
                      className="block max-w-44 truncate text-left enabled:cursor-pointer enabled:hover:text-primary enabled:hover:underline"
                      onClick={() => onDetail({ site: s, action: 'remark' })}
                    >
                      {s.remark || '—'}
                    </button>
                  </TableCell>
                  <TableCell className="text-right">
                    {isAdmin ? (
                      <div className="inline-flex items-center justify-end gap-1">
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={locked}
                          onClick={() => onConfigure(s, false)}
                        >
                          <SlidersHorizontal />
                          {t('web.engineConfigure')}
                        </Button>
                        <ActionMenu subject={s.primary_domain}>
                          <DropdownMenuItem disabled={locked} onSelect={() => onEdit(s)}>
                            <PencilSimple />
                            {t('web.editSite')}
                          </DropdownMenuItem>
                          {['static', 'php'].includes(s.site_type) && (
                            <DropdownMenuItem asChild>
                              <Link
                                to={
                                  '/backups?' +
                                  new URLSearchParams({
                                    site: String(s.id),
                                    scope: 'website',
                                  })
                                }
                              >
                                <Archive />
                                {t('jobs.backup')} ({s.backup_count ?? 0})
                              </Link>
                            </DropdownMenuItem>
                          )}
                          <DropdownMenuItem onSelect={() => onLogs(s)}>
                            <Scroll />
                            {t('web.logs')}
                          </DropdownMenuItem>
                          <DropdownMenuItem onSelect={() => void actions.preview(s.id)}>
                            <Code2 />
                            {t('web.preview')}
                          </DropdownMenuItem>
                          {!stream && (
                            <DropdownMenuItem disabled={locked} onSelect={() => onClone(s)}>
                              <Copy />
                              {t('clone.action')}
                            </DropdownMenuItem>
                          )}
                          <DropdownMenuItem
                            title={t('web.applyHint')}
                            disabled={locked}
                            onSelect={() => void actions.apply(s)}
                          >
                            <RefreshCw />
                            {t('sysx.serviceReload')}
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem
                            disabled={locked}
                            variant="destructive"
                            onSelect={() => onDetail({ site: s, action: 'delete' })}
                          >
                            <Trash2 />
                            {t('common.delete')}
                          </DropdownMenuItem>
                        </ActionMenu>
                        {applyingThis && (
                          <Spinner aria-label={t('web.applying')} className="size-4" />
                        )}
                      </div>
                    ) : !s.custom_config ? (
                      <Button variant="ghost" size="sm" onClick={() => void actions.preview(s.id)}>
                        {t('web.preview')}
                      </Button>
                    ) : (
                      '—'
                    )}
                  </TableCell>
                </TableRow>
              );
            })
          )}
        </TableBody>
      </Table>
      {page.pagination && !loadError && <TablePagination {...page.pagination} />}
    </>
  );
}
