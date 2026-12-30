import { useRef, useState } from 'react';
import { FileArchive, Folder, FolderOpen } from '@phosphor-icons/react';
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
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Label } from '@/components/ui/label';
import { useI18n } from '@/hooks/use-i18n';
import { api, ApiRequestError } from '@/lib/api';
import { formatBytes } from '@/lib/format';
import { useDestination } from './use-destination';
import { reserveCopyName, validFileName } from './file-name';
import type { FileEntry } from './types';

const FORMAT_KEY = 'armilore_archive_format';

interface Props {
  formats: string[];
  items: FileEntry[];
  dir: string;
  onClose: () => void;
  onQueued: (task: SubmittedTask) => void;
}

export function CompressDialog({ items, dir, formats, onClose, onQueued }: Props) {
  const { t } = useI18n();
  const submit = useRef<HTMLButtonElement>(null);
  const choices = formats.filter((f) => f !== 'gz' || (items.length === 1 && !items[0].is_dir));
  const [preferred, setFormat] = useState(() => localStorage.getItem(FORMAT_KEY) ?? 'tar.gz');
  const format = choices.includes(preferred) ? preferred : (choices[0] ?? '');
  const [draft, setBase] = useState<string | null>(null);
  const stem =
    items.length === 1 ? items[0].name : dir.split(/[\\/]/).filter(Boolean).at(-1) || 'archive';
  const suffix = '.' + format;
  const original = stem + suffix;
  const initial =
    new TextEncoder().encode(original).length > 255
      ? reserveCopyName(original, new Set()).slice(0, -suffix.length)
      : stem;
  const input = draft ?? initial;
  const candidate = input.trim() + suffix;
  const invalid = !input.trim() || !validFileName(candidate);
  const lookup = useDestination(
    dir,
    invalid || !format ? '' : candidate,
    'create',
    draft === null ? 0 : 180,
  );
  const alternative = lookup.copies?.get(candidate)?.slice(0, -suffix.length);
  const base = draft === null ? (alternative ?? input) : input;
  const filename = base.trim() + suffix;
  const exists = draft !== null && !!alternative;
  const filenames = items.map(({ name }) => name);

  async function run() {
    try {
      const task = await api.post<SubmittedTask>('/files/compress', {
        dir,
        filename,
        format,
        entries: filenames,
      });
      onQueued(task);
      localStorage.setItem(FORMAT_KEY, format);
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 507) toast.error(t('fs.uploadSpace'));
      else if (err instanceof ApiRequestError && err.status === 409) {
        lookup.refresh();
        toast.error(t('fs.packConflict'));
      } else throw err;
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FileArchive className="size-5 text-primary" />
            {t('fs.compress')}
          </DialogTitle>
          <DialogDescription>{t('fs.packHint')}</DialogDescription>
        </DialogHeader>
        <div className="min-w-0 space-y-4">
          <details
            className="group rounded-md border bg-muted/25 px-3 py-2 text-sm"
            open={items.length === 1}
          >
            <summary className="cursor-pointer font-medium">
              {t('fsx.batchSelected', { count: items.length })}
            </summary>
            <ul className="mt-2 max-h-32 space-y-1 overflow-y-auto border-t pt-2 text-muted-foreground">
              {items.map((item) => (
                <li key={item.path} className="flex items-center justify-between gap-3">
                  <span className="truncate" title={item.name}>
                    {item.name}
                  </span>
                  {item.is_dir ? (
                    <Folder className="size-4 shrink-0" />
                  ) : (
                    <span className="shrink-0 text-xs tabular-nums">{formatBytes(item.size)}</span>
                  )}
                </li>
              ))}
            </ul>
          </details>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Label htmlFor="archive-format">{t('fs.archiveFormat')}</Label>
            {choices.length ? (
              <NativeSelect
                id="archive-format"
                value={format}
                onChange={(e) => setFormat(e.target.value)}
              >
                {choices.map((kind) => (
                  <NativeSelectOption key={kind} value={kind}>
                    .{kind}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            ) : (
              <p role="alert" className="text-sm text-destructive">
                {t('fs.packTool')}
              </p>
            )}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="archive-name">{t('fs.archiveName')}</Label>
            <div className="flex items-center">
              <Input
                id="archive-name"
                value={base}
                onChange={(e) => setBase(e.target.value)}
                aria-invalid={invalid || exists}
                aria-describedby="archive-suffix"
                className="min-w-0 rounded-r-none font-mono"
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) submit.current?.click();
                }}
              />
              <span
                id="archive-suffix"
                className="flex shrink-0 items-center self-stretch rounded-r-md border border-l-0 bg-muted/50 px-3 font-mono text-sm"
              >
                .{format}
              </span>
            </div>
            {lookup.error && (
              <p role="alert" className="text-sm text-destructive">
                {lookup.error}
              </p>
            )}
            {exists && alternative && (
              <Button
                variant="link"
                type="button"
                className="h-auto max-w-full px-0 text-left whitespace-normal break-all"
                size="xs"
                onClick={() => setBase(alternative)}
              >
                {t('fs.queueAlternative', { name: alternative + suffix })}
              </Button>
            )}
            {(invalid || exists) && (
              <p role="alert" className="text-sm text-destructive">
                {t(invalid ? 'fs.fetchNameError' : 'fs.packExists')}
              </p>
            )}
          </div>
          <div className="flex items-start gap-2 rounded-md bg-muted/40 p-3 text-sm">
            <FolderOpen className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <span className="break-all font-mono">{dir}</span>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <AsyncButton
            ref={submit}
            disabled={!format || invalid || exists || !lookup.list}
            onClick={run}
          >
            {t('fs.packStart')}
          </AsyncButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
