import { Archive, PencilSimple, LockSimple, ArrowSquareOut } from '@phosphor-icons/react';
import { Link } from 'react-router';
import { CopyButton } from '@/components/common/copy-button';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { TableCell } from '@/components/ui/table';
import { useI18n } from '@/hooks/use-i18n';
import { runtimeLabel, runtimeLink } from '@/lib/apps/fastcgi';
import { profileDatabaseLink } from '@/lib/databases/profiles';
import { formatTimestamp } from '@/lib/format';
import {
  certificateLabels,
  describeCertificate,
  isStaging,
} from '@/components/certificates/certificate';
import { SiteAddresses, SiteFavorite } from './site-addresses';
import type { siteEndpoints } from './site-bindings';
import type { CertItem, Website } from './types';

interface SiteDomainCellProps {
  site: Website;
  endpoint: ReturnType<typeof siteEndpoints>;
  groupNames: ReadonlyMap<number, string>;
  isAdmin: boolean;
  locked: boolean;
  reload: () => Promise<void>;
  onRemark: () => void;
  onGroup: (id: number) => void;
}

export function SiteDomainCell({
  site: s,
  endpoint,
  groupNames,
  isAdmin,
  locked,
  reload,
  onRemark,
  onGroup,
}: SiteDomainCellProps) {
  const { t } = useI18n();
  const stream = s.site_type === 'stream';
  return (
    <TableCell className="font-medium tabular-nums">
      <div className="flex flex-wrap items-center gap-1.5">
        {isAdmin && <SiteFavorite site={s} reload={reload} />}
        {endpoint.url?.startsWith('https://') && (
          <LockSimple className="size-4" aria-label="HTTPS" />
        )}
        {stream || !endpoint.url || s.primary_domain.includes('*') ? (
          <span className="max-w-64 wrap-anywhere">{s.primary_domain}</span>
        ) : (
          <a
            className="max-w-64 truncate text-(--link) hover:underline"
            href={endpoint.url}
            target="_blank"
            rel="noopener noreferrer"
            title={endpoint.url}
          >
            {s.primary_domain}
            <ArrowSquareOut className="ml-1 inline-block size-4" aria-hidden />
          </a>
        )}
        <CopyButton
          variant="ghost"
          size="icon-xs"
          text={s.primary_domain}
          label={t('common.copy') + ' · ' + s.primary_domain}
        />
        {isAdmin && (
          <Button
            variant="ghost"
            size="icon-xs"
            disabled={locked}
            title={t('web.remark')}
            aria-label={t('web.remark') + ' · ' + s.primary_domain}
            onClick={onRemark}
          >
            <PencilSimple />
          </Button>
        )}
        {!stream && <SiteAddresses site={s} endpoint={endpoint} />}
        {s.custom_config && <Badge variant="outline">{t('siteLink.manual')}</Badge>}
      </div>
      {stream && (
        <div
          className="max-w-56 truncate text-xs text-muted-foreground"
          title={s.spec?.stream_ports?.join(', ')}
        >
          {s.spec?.stream_ports?.join(', ')}
        </div>
      )}
      {(s.group_id || s.name !== s.primary_domain) && (
        <div className="mt-1 flex max-w-64 items-center gap-1.5 text-xs text-muted-foreground">
          {s.group_id && (
            <button
              type="button"
              className="max-w-36 cursor-pointer truncate rounded bg-muted px-1.5 py-0.5 hover:text-foreground"
              title={groupNames.get(s.group_id)}
              onClick={() => onGroup(s.group_id!)}
            >
              {groupNames.get(s.group_id) ?? '#' + s.group_id}
            </button>
          )}
          {s.name !== s.primary_domain && (
            <span className="truncate" title={s.name}>
              {s.name}
            </span>
          )}
        </div>
      )}
    </TableCell>
  );
}

export function SiteTypeCell({ site: s, isAdmin }: { site: Website; isAdmin: boolean }) {
  const { t } = useI18n();
  return (
    <TableCell>
      <Badge variant="secondary" title={s.provider_name || s.provider}>
        {s.spec?.deployment_target_key
          ? t('web.typeDeployment')
          : s.spec?.subsite_parent_id
            ? t('web.typeSubsite')
            : s.spec?.project
              ? t('web.typeRuntime')
              : s.site_type === 'php'
                ? t('web.typeRuntime') + ' [' + runtimeLabel(s.spec?.php, s.php_label) + ']'
                : s.site_type === 'static'
                  ? t('web.typeStatic')
                  : s.site_type === 'stream'
                    ? t('web.typeStream')
                    : t('web.typeProxy')}
      </Badge>
      {s.php_pool && (
        <div className="text-xs text-muted-foreground">
          {t('web.phpPool')} · {s.php_pool}
        </div>
      )}
      {isAdmin && s.site_type === 'php' && !!s.php_install_id && (
        <Link
          className="mt-1 block text-xs text-primary hover:underline"
          to={runtimeLink(s.php_install_id)}
        >
          {t('web.manageRuntimes')}
        </Link>
      )}
      {isAdmin && s.php_socket_ready === false && (
        <Badge variant="warning">{t('siteLink.phpUnavailable')}</Badge>
      )}
      {isAdmin && s.spec?.project && (
        <Link
          className="mt-1 block max-w-52 truncate text-xs text-primary hover:underline"
          to={'/system?' + new URLSearchParams({ tab: 'projects', project: s.spec.project.id })}
        >
          {s.spec.project.name} · {s.spec.project.port}
        </Link>
      )}
      {isAdmin && s.spec?.database && (
        <div className="mt-1 flex items-center gap-1">
          <Link
            className="max-w-52 truncate text-xs text-primary hover:underline"
            title={s.spec.database.profile + ' / ' + s.spec.database.name}
            to={profileDatabaseLink(s.spec.database.profile, s.spec.database.name)}
          >
            {s.spec.database.profile} / {s.spec.database.name}
          </Link>
          <Button asChild size="icon-xs" variant="ghost">
            <Link
              title={t('siteLink.backup')}
              aria-label={t('siteLink.backup') + ' · ' + s.spec.database.name}
              to={'/backups?' + new URLSearchParams({ site: String(s.id), scope: 'database' })}
            >
              <Archive className="size-4" />
            </Link>
          </Button>
        </div>
      )}
    </TableCell>
  );
}

export function SiteCertificate({
  site,
  cert,
  elapsed,
}: {
  site: Website;
  cert?: CertItem;
  elapsed: number;
}) {
  const { t } = useI18n();
  const dates = cert && describeCertificate(cert, elapsed);
  if (!cert || !dates) return <Badge variant="outline">{t('cert.unknown')}</Badge>;
  const unverified =
    site.custom_config ||
    !site.enabled ||
    site.apply_status !== 'applied' ||
    !site.certificate_fingerprint ||
    site.certificate_fingerprint !== cert.fingerprint;
  const failed = ['expired', 'future', 'unknown'].includes(dates.status);
  const variant = failed
    ? 'destructive'
    : dates.status === 'expiring'
      ? 'warning'
      : unverified || isStaging(cert) || cert.source === 'self_signed'
        ? 'secondary'
        : 'success';
  const title = [
    cert.name,
    formatTimestamp(cert.not_after),
    t(certificateLabels[dates.status]),
    unverified && t('cert.reapply'),
    isStaging(cert) && t('cert.staging'),
    cert.source === 'self_signed' && t('cert.selfSigned'),
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <Badge variant={variant} title={title}>
      {dates.remaining > 0
        ? t('cert.remaining', { days: Math.ceil(dates.remaining / 86400) })
        : t(certificateLabels[dates.status])}
    </Badge>
  );
}
