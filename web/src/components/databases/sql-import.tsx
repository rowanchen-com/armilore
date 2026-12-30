import { useEffect, useRef, useState } from 'react';
import { Sha256Field } from '@/components/common/sha256-field';
import { expectedSha256 } from '@/lib/files/checksum';
import { ArchivePicker } from '@/components/common/archive-picker';
import { ServerPathField } from '@/components/common/server-path-field';
import type { SubmittedTask } from '@/lib/tasks/status';
import { Button } from '@/components/ui/button';
import { DialogFooter } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useTaskUpload } from '@/hooks/use-task-upload';
import { TaskUploadStatus } from '@/components/common/task-upload-status';
import { useI18n } from '@/hooks/use-i18n';
import { api, ApiRequestError, errorMessage } from '@/lib/api';
import { formatBytes } from '@/lib/format';
import { sqlTarget } from '@/lib/databases/sql-diagnostics';
import { checkedTask, uploadError, type UploadReview } from '@/lib/tasks/upload';
import type { TransferProps } from './sql-transfer';
import { DatabaseImpact, type Impact } from './database-impact';
import { SqlDiagnostics } from './sql-diagnostics';

const endpoint = '/databases/ops/import';

type Review = Impact &
  UploadReview & {
    used_bytes: number;
    revision: string;
    engine: string;
    name: string;
    bytes: number;
    tables: number;
  };

export function SqlImport(props: TransferProps) {
  const { database, busy, setBusy, onSubmitted } = props;
  const { t } = useI18n();
  const transfer = useTaskUpload(endpoint, endpoint + '/upload');
  const { phase, pending, uncertain } = transfer;
  const { target, postgres } = sqlTarget(props);
  const extensions =
    '.sql,.gz,.tar,.tgz,.zip,.7z,.bz2,.xz,.zst' + (postgres ? ',.dump,.backup' : '');
  const [viewSessions, setViewSessions] = useState(false);
  const [server, setServer] = useState(false);
  const [path, setPath] = useState('');
  const [file, setFile] = useState<File>();
  const [review, setReview] = useState<Review>();
  const [confirmation, setConfirmation] = useState('');
  const [checksum, setChecksum] = useState('');
  const sha256 = expectedSha256(checksum);
  const [error, setError] = useState('');
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  const input = server
    ? { kind: 'server', path }
    : file
      ? { kind: 'upload', name: file.name, bytes: file.size }
      : undefined;
  function reset() {
    setError('');
    setReview(undefined);
    setConfirmation('');
    transfer.reset();
  }
  async function discard() {
    if (busy) return;
    setBusy(true);
    try {
      if (await transfer.discard()) reset();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  async function proceed() {
    if (
      busy ||
      controller.current ||
      !input ||
      sha256 === null ||
      (review && confirmation !== database)
    )
      return;
    const selection = { target, database, input };
    setBusy(true);
    setError('');
    const current = new AbortController();
    controller.current = current;
    try {
      if (!review) {
        const next = server
          ? await api.post<Review>(endpoint + '/plan', selection, true)
          : await transfer.review<Review>(selection, current.signal);
        if (current.signal.aborted) return;
        if (next && 'task_id' in next) {
          onSubmitted(checkedTask(next, t));
          return;
        }
        if (!next?.revision || (file && (next.name !== file.name || next.bytes !== file.size)))
          throw new Error(t('fs.uploadInvalidAck'));
        setReview(next);
        return;
      }
      const request = {
        selection,
        revision: review.revision,
        confirmation,
        sha256: sha256 || undefined,
      };
      if (!server && file) {
        const result = await transfer.send(review, request, file, current.signal);
        onSubmitted(result);
      } else {
        onSubmitted(checkedTask(await api.post<SubmittedTask>(endpoint, request, true), t));
      }
    } catch (e) {
      if (current.signal.aborted) return;
      const code = e instanceof ApiRequestError ? e.status : 0;
      if (server || !review || code === 404 || code === 409) reset();
      setError(
        server || !review
          ? errorMessage(e)
          : code === 404
            ? t('sqlImport.expired')
            : code === 409
              ? t('sqlImport.changed')
              : (uploadError(e, t) ?? errorMessage(e)),
      );
    } finally {
      controller.current = null;
      setBusy(false);
    }
  }
  const sending = phase && phase !== 'finishing';
  return (
    <>
      {viewSessions && (
        <SqlDiagnostics
          {...('profile' in props
            ? { profile: props.profile }
            : { instance: props.instance, engine: props.engine })}
          sessionsFor={database}
          setBusy={setBusy}
        />
      )}
      <div hidden={viewSessions} className="space-y-4 text-sm">
        <fieldset disabled={busy || uncertain} className="min-w-0 space-y-3">
          <Tabs
            value={server ? 'server' : 'upload'}
            onValueChange={(value) => {
              setChecksum('');
              setServer(value === 'server');
              setFile(undefined);
              reset();
            }}
          >
            <TabsList>
              <TabsTrigger value="upload">{t('fs.upload')}</TabsTrigger>
              <TabsTrigger value="server">{t('containers.serverFile')}</TabsTrigger>
            </TabsList>
          </Tabs>
          {server ? (
            <ServerPathField
              label={t('containers.serverFile')}
              value={path}
              onChange={(value) => {
                setChecksum('');
                setPath(value);
                reset();
              }}
              placeholder="/backup/database.sql.gz"
            />
          ) : (
            <ArchivePicker
              file={file}
              accept={extensions}
              label={t('sqlImport.drop')}
              onSelect={(selected) => {
                reset();
                setChecksum('');
                setFile(selected.size ? selected : undefined);
                if (!selected.size) setError(t('fs.emptyFile'));
              }}
            />
          )}
          {!review && (
            <p className="text-xs text-muted-foreground">
              {t('sqlImport.formats')} {extensions.split(',').join(' · ')}
              <span className="block mt-1">{t('sqlImport.archives')}</span>
            </p>
          )}
          {(review || checksum) && <Sha256Field value={checksum} onChange={setChecksum} />}
        </fieldset>
        {review && (
          <DatabaseImpact
            busy={busy || uncertain}
            review={review}
            bytes={review.used_bytes}
            onSessions={() => {
              reset();
              setViewSessions(true);
            }}
          >
            <dt className="text-muted-foreground">{t('sqlImport.target')}</dt>
            <dd className="break-all font-medium">
              {database} · {review.engine === 'postgres' ? 'PostgreSQL' : 'MySQL'} ·{' '}
              {t('sqlImport.tables', { count: review.tables })}
            </dd>
            {server && (
              <>
                {' '}
                <dt className="text-muted-foreground">{t('backups.fileName')}</dt>
                <dd className="break-all">
                  {review.name} · {formatBytes(review.bytes)}
                </dd>{' '}
              </>
            )}
          </DatabaseImpact>
        )}
        {review && (review.sessions > 0 || review.sites.length > 0) && (
          <p className="font-medium" role="alert">
            {t('dbRemoval.pause')}
          </p>
        )}
        <p className="text-muted-foreground leading-relaxed">{t('sqlImport.trusted')}</p>
        {review && !server && (
          <TaskUploadStatus transfer={transfer} busy={busy} discard={discard} review={review} />
        )}
        {review && !phase && !uncertain && (
          <label className="grid gap-2 break-all">
            {t('common.typeToConfirm', { text: database })}
            <Input
              autoComplete="off"
              spellCheck={false}
              disabled={busy}
              value={confirmation}
              onChange={(e) => setConfirmation(e.currentTarget.value)}
            />
          </label>
        )}
        {error && (
          <p className="break-words text-destructive" role="alert">
            {error}
          </p>
        )}
      </div>
      <DialogFooter>
        {viewSessions ? (
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => {
              setViewSessions(false);
              void proceed();
            }}
          >
            {t('diag.review')}
          </Button>
        ) : sending ? (
          <Button variant="outline" onClick={() => controller.current?.abort()}>
            {t('fs.uploadPause')}
          </Button>
        ) : (
          <Button
            disabled={
              busy ||
              sha256 === null ||
              (server ? !path.trim() : !file) ||
              (review !== undefined && confirmation !== database)
            }
            onClick={() => void proceed()}
          >
            {busy && <Spinner />}
            {phase === 'finishing'
              ? t('fs.queuing')
              : uncertain
                ? t('fs.retrySubmission')
                : !review
                  ? t('sqlImport.review')
                  : pending && pending.offset < pending.size
                    ? t('sqlImport.resume')
                    : t('sqlImport.start')}
          </Button>
        )}
      </DialogFooter>
    </>
  );
}
