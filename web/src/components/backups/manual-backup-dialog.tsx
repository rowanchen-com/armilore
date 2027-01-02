import { useState } from 'react';
import { AsyncButton } from '@/components/common/async-button';
import { NativeInput } from '@/components/ui/native-input';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { StorageSelect } from '@/components/backups/storage-select';
import type { InstalledAppInstance } from '@/lib/apps/types';
import type { Website } from '@/components/websites/types';
import { useI18n } from '@/hooks/use-i18n';
import { dbAddress, profileTarget, type DbProfile } from '@/lib/databases/profiles';
import { instanceSource } from '@/lib/databases/instance';
import { api } from '@/lib/api';
import type { StorageTarget } from '@/lib/backup-storage';

export interface WebsiteSelection {
  sites: Website[];
  targets: StorageTarget[];
  skipped: number;
}

export interface DatabaseSelection {
  names: string[];
  profile: DbProfile;
  targets: StorageTarget[];
}

export interface InstanceSelection {
  names: string[];
  instance: InstalledAppInstance;
  engine: 'postgres' | 'mysql';
  targets: StorageTarget[];
}

type Props = (WebsiteSelection | DatabaseSelection | InstanceSelection) & {
  close: () => void;
  onSubmitted: (task: number) => void;
};

export function ManualBackupDialog(props: Props) {
  const { t } = useI18n();
  const { targets, close, onSubmitted } = props;
  const [include, setInclude] = useState(false);
  const [storage, setStorage] = useState(0);
  const [busy, setBusy] = useState(false);
  const target = targets.find((item) => item.id === storage);
  const local = 'instance' in props;
  const sql = 'names' in props;
  const count = sql ? props.names.length : props.sites.length;

  async function submit() {
    setBusy(true);
    try {
      const selection = sql
        ? {
            mode: 'databases',
            source: local
              ? instanceSource(props.instance, props.engine)
              : {
                  kind: 'profile',
                  ...profileTarget(props.profile),
                  created_at: props.profile.created_at,
                },
            names: props.names,
          }
        : {
            mode: 'websites',
            sites: props.sites.map(({ id, revision }) => ({ id, revision })),
            include_site_databases: include,
          };
      const result = await api.post<{ task_id: number }>('/backup-records/batch', {
        ...selection,
        storage_id: storage,
        storage_revision: target?.revision ?? 0,
      });
      onSubmitted(result.task_id);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogContent showCloseButton={!busy} className="max-w-xl">
        <DialogHeader>
          <DialogTitle>
            {t('jobs.backUpNow')} · {count}
          </DialogTitle>
          <DialogDescription>
            {t(local ? 'jobs.onceInstancePolicy' : sql ? 'jobs.onceSqlPolicy' : 'jobs.oncePolicy')}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3 text-sm">
          {sql ? (
            <>
              <div className="wrap-anywhere">
                <span className="font-medium">
                  {local ? props.instance.name : props.profile.name}
                </span>
                <span className="ml-2 text-xs text-muted-foreground">
                  {local
                    ? props.instance.app_name + ' · ' + props.instance.version
                    : dbAddress(props.profile)}
                </span>
              </div>
              <ul className="max-h-[30vh] divide-y overflow-y-auto rounded-md border">
                {props.names.map((name) => (
                  <li key={name} className="px-3 py-2 font-mono wrap-anywhere">
                    {name}
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <SiteList
              sites={props.sites}
              skipped={props.skipped}
              include={include}
              setInclude={setInclude}
              busy={busy}
            />
          )}
          <label className="grid gap-1.5">
            <span className="font-medium">{t('bk.storage')}</span>
            <StorageSelect
              targets={targets}
              value={storage}
              disabled={busy}
              onChange={setStorage}
            />
          </label>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={close}>
            {t('common.cancel')}
          </Button>
          <AsyncButton disabled={storage > 0 && !target} onClick={submit}>
            {t('bk.createObject')}
          </AsyncButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function SiteList({
  sites,
  skipped,
  include,
  setInclude,
  busy,
}: Omit<WebsiteSelection, 'targets'> & {
  include: boolean;
  setInclude: (value: boolean) => void;
  busy: boolean;
}) {
  const { t } = useI18n();
  const linked = sites.filter((site) => site.spec?.database).length;
  return (
    <>
      {skipped > 0 && (
        <p className="text-muted-foreground">{t('jobs.skipProxies', { count: skipped })}</p>
      )}
      <ul className="max-h-[30vh] divide-y overflow-y-auto rounded-md border">
        {sites.map((site) => {
          const db = site.spec?.database;
          return (
            <li key={site.id} className="space-y-0.5 px-3 py-2 wrap-anywhere">
              <div className="font-medium">{site.primary_domain}</div>
              <div className="text-xs text-muted-foreground">{site.document_root}</div>
              {include && db && (
                <div className="text-xs">
                  {db.profile} / {db.name}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {linked > 0 && (
        <label className="flex cursor-pointer items-center gap-2 font-medium select-none">
          <NativeInput
            type="checkbox"
            className="size-4 shrink-0 accent-primary"
            checked={include}
            disabled={busy}
            onChange={(e) => setInclude(e.target.checked)}
          />
          {t('bk.includeDatabase')} ({linked})
        </label>
      )}
      <div className="space-y-1 text-xs leading-relaxed" aria-live="polite">
        {include && <p>{t('jobs.siteDbPreview', { linked, files: sites.length - linked })}</p>}
        <p className="text-muted-foreground">{t(include ? 'bk.pairHint' : 'bk.filesOnly')}</p>
      </div>
    </>
  );
}
