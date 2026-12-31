import { useState } from 'react';
import { useTaskJobs } from '@/components/tasks/use-task-jobs';
import { BackupRecords } from './backup-records';
import { ArrowLeft, Database, FolderOpen } from '@phosphor-icons/react';
import { Link } from 'react-router';

import { Button } from '@/components/ui/button';
import { CardContent } from '@/components/ui/card';
import { useI18n } from '@/hooks/use-i18n';
import { useBackupWebsites } from './backup-sources';
import { BackupWorkspace } from './backup-workspace';

type SiteScope = 'website' | 'database';

export function ObjectBackupsTab({
  siteId,
  siteScope,
  directory,
  compose,
  record,
}: {
  siteId: string | null;
  record: string | null;
  siteScope: SiteScope;
  directory?: string;
  compose?: string;
}) {
  return (
    <CardContent className="min-w-0 space-y-4 px-card pb-card">
      {record !== null ? (
        <BackupRecordView id={record} site={siteId} />
      ) : siteId !== null ? (
        <LinkedSite id={siteId} scope={siteScope} />
      ) : (
        <BackupWorkspace initialDirectory={directory} initialCompose={compose} />
      )}
    </CardContent>
  );
}

function BackupRecordView({ id, site }: { id: string; site: string | null }) {
  const { t } = useI18n();
  const jobs = useTaskJobs();
  const [working, setWorking] = useState(false);
  const query = new URLSearchParams({ record_id: id });
  if (site) {
    query.set('website_id', site);
    query.set('scope', 'website');
  }
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <strong className="min-w-0 wrap-anywhere">
          {t('bk.history')} #{id}
        </strong>
        <Button size="sm" variant="link" asChild>
          <Link
            to={
              site
                ? '/backups?' + new URLSearchParams({ site, scope: 'website' })
                : '/backups?tab=objects'
            }
          >
            {t(site ? 'bk.targetHistory' : 'bk.history')}
          </Link>
        </Button>
      </div>
      <BackupRecords
        key={query.toString()}
        version={jobs.version}
        onSubmitted={jobs.submitted}
        onShowTask={jobs.show}
        filter={query.toString()}
        working={working}
        setWorking={setWorking}
      />
      {jobs.dialog}
    </>
  );
}

function LinkedSite({ id, scope }: { id: string; scope: SiteScope }) {
  const { t } = useI18n();
  const { sites, loadError, refresh } = useBackupWebsites();
  const site = sites?.find((s) => String(s.id) === id);
  const database = site?.spec?.database;
  const canBackUpFiles = site && ['static', 'php'].includes(site.site_type);
  const canBackUpDatabase = database?.profile && database.name;
  const available = scope === 'website' ? canBackUpFiles : canBackUpDatabase;
  const url = (part: SiteScope) => '/backups?' + new URLSearchParams({ site: id, scope: part });
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="ghost" size="sm" asChild>
          <Link to="/websites">
            <ArrowLeft className="size-3.5" />
            {t('web.sites')}
          </Link>
        </Button>
        {site && <strong className="min-w-0 break-all text-title">{site.primary_domain}</strong>}
        <Button variant="link" size="sm" className="ml-auto" asChild>
          <Link to="/backups?tab=objects">{t('bk.history')}</Link>
        </Button>
      </div>
      {loadError ? (
        <p role="alert" className="text-sm text-destructive">
          {loadError}
          <Button variant="link" size="sm" onClick={refresh}>
            {t('common.refresh')}
          </Button>
        </p>
      ) : !sites ? (
        <p role="status" className="py-4 text-sm">
          {t('common.loading')}
        </p>
      ) : (
        <>
          {site && (
            <nav className="flex flex-wrap gap-2" aria-label={t('bk.scope')}>
              {canBackUpFiles && (
                <Button variant={scope === 'website' ? 'secondary' : 'outline'} size="sm" asChild>
                  <Link to={url('website')} aria-current={scope === 'website' ? 'page' : undefined}>
                    <FolderOpen className="size-4" />
                    {t('bk.siteFiles')}
                  </Link>
                </Button>
              )}
              {canBackUpDatabase && (
                <Button variant={scope === 'database' ? 'secondary' : 'outline'} size="sm" asChild>
                  <Link
                    to={url('database')}
                    aria-current={scope === 'database' ? 'page' : undefined}
                  >
                    <Database className="size-4" />
                    {t('siteLink.database')}
                  </Link>
                </Button>
              )}
            </nav>
          )}
          {site && available ? (
            <BackupWorkspace key={scope} site={site} part={scope} />
          ) : (
            <p role="alert" className="py-4 text-sm text-destructive">
              {t(site && scope === 'database' ? 'siteLink.missing' : 'bk.selectAgain')}
            </p>
          )}
        </>
      )}
    </>
  );
}
