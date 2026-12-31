import { expectedSha256 } from '@/lib/files/checksum';
import { Sha256Field } from '@/components/common/sha256-field';
import { useRef, useState } from 'react';
import { formatBytes } from '@/lib/format';
import { ServerPathField } from '@/components/common/server-path-field';
import { RemoteSource } from './remote-source';
import { useDestination } from './use-destination';
import { validUploadName } from './file-name';
import { CloudArrowDown } from '@phosphor-icons/react';
import { toast } from 'sonner';
import { AsyncButton } from '@/components/common/async-button';
import type { SubmittedTask } from '@/lib/tasks/status';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { useI18n } from '@/hooks/use-i18n';
import { api, ApiRequestError } from '@/lib/api';

function validDownloadName(name: string) {
  return validUploadName(name) && !/[\u202a-\u202e\u2066-\u2069]/u.test(name);
}

function suggestedName(input: string) {
  if (!/^https?:\/\//.test(input) || input.length > 4096 || /[\\#\p{Cc}]/u.test(input)) return null;
  try {
    const url = new URL(input);
    if (url.username || url.password || url.port === '0' || url.href.length > 4096) return null;
    const name = url.pathname.split('/').at(-1);
    if (!name) return 'download.bin';
    const decoded = decodeURIComponent(name).trim();
    return validDownloadName(decoded) ? decoded : 'download.bin';
  } catch {
    return null;
  }
}

interface RemoteFetchProps {
  open: boolean;
  dir: string;
  onClose: () => void;
  onQueued: (task: SubmittedTask, directory: string) => void;
}

export function RemoteFetchDialog({ open, dir, onClose, onQueued }: RemoteFetchProps) {
  return (
    <Dialog open={open} onOpenChange={(show) => !show && onClose()}>
      <DialogContent className="max-w-lg">
        <FetchForm
          dir={dir}
          onClose={onClose}
          onQueued={(task, folder) => {
            onQueued(task, folder);
            onClose();
          }}
        />
      </DialogContent>
    </Dialog>
  );
}

function FetchForm({ dir, onClose, onQueued }: Omit<RemoteFetchProps, 'open'>) {
  const { locale, t } = useI18n();
  const submitButton = useRef<HTMLButtonElement>(null);
  const [url, setUrl] = useState('');
  const [filename, setFilename] = useState('');
  const [directory, setDirectory] = useState(dir);
  const [checksum, setChecksum] = useState('');
  const [resume, setResume] = useState(false);
  const suggested = suggestedName(url.trim());
  const name = filename.trim() || suggested || '';
  const sha256 = expectedSha256(checksum);
  const invalidName = !!name && !validDownloadName(name);
  const invalidHash = sha256 === null;
  const target = directory.trim() ? directory : '';
  const lookup = useDestination(target, !suggested || invalidName ? '' : name, 'create', 300);
  const capacity = lookup.list?.capacity;
  const alternative = lookup.copies?.get(name);
  const ready = !!suggested && !invalidName && !invalidHash && !alternative && !!lookup.list;

  async function run() {
    if (!ready || !lookup.list) return;
    const folder = lookup.list.path;
    try {
      const task = await api.post<SubmittedTask>('/files/fetch-url', {
        dir: folder,
        url: url.trim(),
        filename: name,
        sha256,
        resume_on_restart: resume,
      });
      onQueued(task, folder);
    } catch (err) {
      if (
        err instanceof ApiRequestError &&
        err.message === 'could not protect download checkpoint'
      ) {
        toast.error(t('fs.fetchCheckpoint'));
        return;
      }
      if (err instanceof ApiRequestError && err.status === 507) toast.error(t('fs.uploadSpace'));
      else if (err instanceof ApiRequestError && err.status === 409) {
        lookup.refresh();
        toast.error(t('fs.fetchConflict'));
      } else if (
        err instanceof ApiRequestError &&
        err.status === 400 &&
        err.message === 'invalid download URL'
      ) {
        toast.error(t('fs.fetchPublic'));
      } else throw err;
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2">
          <CloudArrowDown className="size-5 text-primary" />
          {t('fsx.remoteFetch')}
        </DialogTitle>
        <DialogDescription>{t('fs.fetchHint')}</DialogDescription>
      </DialogHeader>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          submitButton.current?.click();
        }}
      >
        <div className="min-w-0 space-y-4">
        <RemoteSource
          url={url}
          valid={!!suggested}
          name={name}
          capacity={capacity}
          onChange={setUrl}
          onName={setFilename}
        />
        <ServerPathField
          directory
          initial={dir}
          label={t('fsx.batchTargetDir')}
          value={directory}
          onChange={setDirectory}
          shortcuts={[dir]}
        />
        {(capacity != null || alternative || lookup.error) && (
          <div className="flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
            {capacity != null && (
              <span className="tabular-nums" title={capacity.toLocaleString(locale) + ' B'}>
                {t('fs.fetchCapacity', { size: formatBytes(capacity) })}
              </span>
            )}
            <Button
              variant="link"
              type="button"
              size="xs"
              className="px-0"
              onClick={lookup.refresh}
            >
              {t('common.refresh')}
            </Button>
          </div>
        )}
        {!target && (
          <p role="alert" className="text-sm text-destructive">
            {t('fs.missingParent')}
          </p>
        )}
        <div className="space-y-1.5">
          <Label htmlFor="fetch-name">{t('fsx.remoteFilename')}</Label>
          <Input
            id="fetch-name"
            className="font-mono"
            value={filename}
            aria-busy={lookup.busy}
            aria-invalid={invalidName || !!alternative}
            onChange={(e) => setFilename(e.target.value)}
            placeholder={suggested || 'archive.tar.gz'}
          />
          {invalidName && <p className="text-sm text-destructive">{t('fs.fetchNameError')}</p>}
          {lookup.error && (
            <p role="alert" className="text-sm text-destructive">
              {lookup.error}
            </p>
          )}
          {alternative && (
            <div role="status" className="space-y-1.5 text-sm">
              <p className="text-destructive">{t('fs.fetchConflict')}</p>
              <p className="break-all text-muted-foreground">
                {t('fs.queueAlternative', { name: alternative })}
              </p>
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => setFilename(alternative)}
              >
                {t('fs.keepBoth')}
              </Button>
            </div>
          )}
        </div>
        <Sha256Field value={checksum} onChange={setChecksum} />
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-3">
            <Label htmlFor="fetch-restart">{t('fs.fetchResume')}</Label>
            <Switch
              id="fetch-restart"
              size="sm"
              checked={resume}
              onCheckedChange={setResume}
              aria-describedby={resume ? 'fetch-restart-note' : undefined}
            />
          </div>
          {resume && (
            <p id="fetch-restart-note" className="text-sm text-muted-foreground">
              {t('fs.fetchResumeHint')}
            </p>
          )}
        </div>
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          {t('common.cancel')}
        </Button>
        <AsyncButton ref={submitButton} disabled={!ready} onClick={run}>
          {t('fs.fetchStart')}
        </AsyncButton>
      </DialogFooter>
      </form>
    </>
  );
}
