import { useEffect, useRef, useState } from 'react';
import { UploadSimple } from '@phosphor-icons/react';
import { toast } from 'sonner';
import { BackupWorkspace } from '@/components/backups/backup-workspace';
import { BackupRecords } from '@/components/backups/backup-records';
import { AsyncButton } from '@/components/common/async-button';
import { useTaskJobs } from '@/components/tasks/use-task-jobs';
import { Button } from '@/components/ui/button';
import { DialogBody } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useI18n } from '@/hooks/use-i18n';
import { api, apiUpload, errorMessage } from '@/lib/api';
import type { InstalledAppInstance } from '@/lib/apps/types';
import { formatBytes } from '@/lib/format';
import type { SubmittedTask } from '@/lib/tasks/status';
import { AppDialog } from './app-dialog';

interface Props {
  instance: InstalledAppInstance;
  mode: 'import' | 'backup';
  onClose: () => void;
}

export function AppBackupDialog({ instance, mode, onClose }: Props) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  return (
    <AppDialog
      title={t(mode === 'import' ? 'bk.importApp' : 'bk.manageApp') + ' · ' + instance.name}
      busy={busy}
      drawer={mode === 'backup'}
      onClose={onClose}
    >
      <DialogBody className="space-y-4">
        {mode === 'backup' ? (
          <BackupWorkspace fixedApp={instance} onLeave={onClose} onBusyChange={setBusy} />
        ) : (
          <ImportArchive
            key={instance.install_id}
            instance={instance}
            onClose={onClose}
            busy={busy}
            setBusy={setBusy}
          />
        )}
      </DialogBody>
    </AppDialog>
  );
}

function ImportArchive({
  instance,
  onClose,
  busy,
  setBusy,
}: Omit<Props, 'mode'> & { busy: boolean; setBusy: (busy: boolean) => void }) {
  const { t } = useI18n();
  const jobs = useTaskJobs();
  const picker = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File>();
  const [sent, setSent] = useState(0);
  const [request, setRequest] = useState<AbortController>();
  const [imported, setImported] = useState<number>();
  const latest = useRef<number | null>(null);
  useEffect(() => () => request?.abort(), [request]);
  const filter = new URLSearchParams({
    scope: 'app',
    install_id: String(instance.install_id),
    ...(imported ? { record_id: String(imported) } : {}),
  }).toString();

  async function upload() {
    if (!file || busy) return;
    if (!/\.(?:tar\.(?:gz|zst)|zip)$/i.test(file.name) || !file.size || file.size > 2 * 1024 ** 3) {
      throw new Error(t('bk.appArchiveLimit'));
    }
    const query = new URLSearchParams({
      install_id: String(instance.install_id),
      name: instance.name,
      version: instance.version,
      filename: file.name,
      size: String(file.size),
    });
    const controller = new AbortController();
    latest.current = null;
    setRequest(controller);
    setSent(0);
    setBusy(true);
    try {
      const task = await apiUpload<SubmittedTask>(
        '/backup-records/import-app?' + query,
        file,
        controller.signal,
        setSent,
      );
      setFile(undefined);
      if (picker.current) picker.current.value = '';
      setImported(undefined);
      latest.current = task.task_id;
      jobs.submitted(task, () => {
        // The server links the task to a new record or an identical existing
        // download. Keep the selected row scoped to this installation.
        void api
          .get<{ status: string; backup_record: number | null }>('/tasks/' + task.task_id, true)
          .then(({ status, backup_record }) => {
            if (latest.current === task.task_id && status === 'success' && backup_record) {
              setImported(backup_record);
            }
          })
          .catch((error) => toast.error(errorMessage(error)));
      });
    } catch (error) {
      if (!controller.signal.aborted) throw error;
    } finally {
      setRequest(undefined);
      setBusy(false);
    }
  }

  return (
    <>
      <div className="space-y-3 rounded-lg border bg-muted/25 p-3">
        <p className="break-all font-mono text-xs">
          {instance.install_dir} · {instance.version}
        </p>
        <p className="text-sm leading-relaxed">{t('bk.appArchiveHint', { name: instance.name })}</p>
        <p className="text-xs text-muted-foreground">{t('bk.appArchiveLimit')}</p>
        <div className="flex flex-wrap gap-2">
          <Input
            ref={picker}
            type="file"
            className="min-w-0 flex-1 basis-64"
            aria-label={t('bk.importApp')}
            accept=".tar.gz,.tar.zst,.zip"
            disabled={busy || jobs.active.length > 0}
            onChange={(event) => setFile(event.currentTarget.files?.[0])}
          />
          {request ? (
            <Button
              type="button"
              variant="outline"
              disabled={sent === file?.size}
              onClick={() => request.abort()}
            >
              {t('common.cancel')}
            </Button>
          ) : (
            <AsyncButton onClick={upload} disabled={!file || busy || jobs.active.length > 0}>
              <UploadSimple className="size-4" />
              {t('bk.importApp')}
            </AsyncButton>
          )}
        </div>
        {request && file && (
          <div className="space-y-1 text-xs tabular-nums" role="status">
            {t('fs.uploadSent')} · {formatBytes(sent)} / {formatBytes(file.size)}
            <progress className="block h-1.5 w-full accent-primary" max={file.size} value={sent} />
          </div>
        )}
        {jobs.active.map((id) => (
          <Button key={id} type="button" size="sm" variant="link" onClick={() => jobs.show(id)}>
            {t('tasks.log')} #{id}
          </Button>
        ))}
        {imported && (
          <div className="flex flex-wrap items-center justify-between gap-2" role="status">
            <span className="font-medium">{t('bk.appArchiveReady', { id: imported })}</span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => setImported(undefined)}
            >
              {t('bk.history')}
            </Button>
          </div>
        )}
      </div>
      <BackupRecords
        key={filter}
        filter={filter}
        appImport
        onLeave={onClose}
        onSubmitted={jobs.submitted}
        onShowTask={jobs.show}
        version={jobs.version}
        working={busy || jobs.active.length > 0}
        setWorking={setBusy}
      />
      {jobs.dialog}
    </>
  );
}
