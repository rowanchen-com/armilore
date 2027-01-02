import { useMemo, useRef, useState } from 'react';
import { FolderPlus, UploadSimple, Trash } from '@phosphor-icons/react';
import { toast } from 'sonner';
import { NativeInput } from '@/components/ui/native-input';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { DialogPresence, Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { AddressBar } from '@/components/files/address-bar';
import { useI18n } from '@/hooks/use-i18n';
import type { AgentTarget } from '@/lib/agent-target';
import { errorMessage } from '@/lib/api';
import { containerFiles, type ContainerEntry } from '@/lib/docker/files';
import { useDirectory } from './use-directory';
import { OperationStatus } from './operations';
import { useOperations } from './use-operations';
import { FilesTable } from './files-table';
import { ContainerFileEditor } from './editor';

interface Props {
  target: string;
  name: string;
  node?: AgentTarget;
  close: () => void;
}

export function ContainerFiles({ target, name, node, close }: Props) {
  const { t } = useI18n();
  const client = useMemo(() => containerFiles(target, node, t), [target, node, t]);
  const directory = useDirectory(client);
  const operations = useOperations(client, directory, name);
  const [editing, setEditing] = useState<ContainerEntry>();
  const [folder, setFolder] = useState<{ parent: string; name: string }>();
  const newFolder = folder?.parent === directory.path ? folder.name : undefined;
  const setNewFolder = (name?: string) =>
    setFolder(name === undefined ? undefined : { parent: directory.path, name });
  const [saving, setSaving] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const { listing, path, loading, rows, error } = directory;
  const busy = operations.busy || saving;
  const selected = rows.selectedEntries;
  const blocked = selected.some((entry) => entry.protected || entry.kind === 'other');
  function open(entry: ContainerEntry) {
    if (entry.kind === 'dir') directory.load(entry.path);
    else if (entry.kind === 'file') setEditing(entry);
  }
  async function createFolder() {
    if (
      !newFolder ||
      busy ||
      !listing ||
      loading ||
      newFolder.includes('/') ||
      ['.', '..'].includes(newFolder)
    )
      return;
    setSaving(true);
    try {
      await client.mkdir((path === '/' ? '' : path) + '/' + newFolder);
      setNewFolder(undefined);
      directory.refresh();
      toast.success(t('common.folderCreated') + ' · ' + newFolder);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(value) => {
        if (!value && !busy && !editing) close();
      }}
    >
      <DialogContent
        scrollable={false}
        showCloseButton={!busy}
        className="flex h-[82dvh] max-w-5xl flex-col gap-0 overflow-hidden p-0"
        onEscapeKeyDown={(e) => {
          if (e.target instanceof HTMLInputElement || newFolder !== undefined) {
            e.preventDefault();
            if (!saving) setNewFolder(undefined);
          }
        }}
        onKeyDown={(e) => {
          if (!e.altKey || busy || editing || loading || e.target instanceof HTMLInputElement)
            return;
          const action =
            e.key === 'ArrowLeft'
              ? directory.back
              : e.key === 'ArrowRight'
                ? directory.forward
                : e.key === 'ArrowUp' && directory.parent
                  ? () => directory.load(directory.parent)
                  : undefined;
          if (action) {
            e.preventDefault();
            action();
          }
        }}
      >
        <DialogTitle className="flex min-w-0 items-baseline gap-2 border-b px-4 py-3.5 pr-12">
          <span className="shrink-0">{t('containers.files')}</span>
          <span className="truncate text-sm font-normal text-muted-foreground">
            {[node?.name, name].filter(Boolean).join(' · ')}
          </span>
        </DialogTitle>
        <fieldset disabled={busy} className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="grid shrink-0 gap-2 p-3">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <div className="flex min-w-0 flex-1 basis-80">
                <AddressBar
                  directory={path}
                  parent={directory.parent}
                  back={directory.back}
                  forward={directory.forward}
                  refresh={directory.refresh}
                  loading={loading}
                  load={directory.load}
                />
              </div>
              <Input
                className="min-w-0 flex-1 basis-44 sm:max-w-56"
                type="search"
                aria-label={t('fs.filter')}
                placeholder={t('fs.filter')}
                value={directory.query}
                onChange={(e) => directory.filter(e.target.value)}
              />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <NativeInput
                type="file"
                multiple
                className="hidden"
                ref={input}
                onChange={(e) => {
                  const files = Array.from(e.target.files ?? []);
                  e.target.value = '';
                  operations.upload(files);
                }}
              />
              <Button
                size="sm"
                disabled={loading || !listing}
                title={t('containers.filesUploadHint')}
                onClick={() => input.current?.click()}
              >
                <UploadSimple className="size-4" />
                {t('fs.upload')}
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={loading || !listing}
                onClick={() => setNewFolder('')}
              >
                <FolderPlus className="size-4" />
                {t('fs.mkdir')}
              </Button>
              {selected.length > 0 && (
                <Button
                  size="sm"
                  variant="outline"
                  className="text-destructive"
                  title={blocked ? t('containers.filesProtected') : undefined}
                  disabled={loading || blocked}
                  onClick={() => operations.remove(selected)}
                >
                  <Trash className="size-4" />
                  {t('common.delete')} ({selected.length})
                </Button>
              )}
              <label className="ml-auto flex items-center gap-2 text-sm">
                <NativeInput
                  type="checkbox"
                  className="accent-primary"
                  checked={directory.hidden}
                  onChange={(e) => directory.showHidden(e.target.checked)}
                />
                {t('fs.hidden')}
              </label>
            </div>
            {newFolder !== undefined && (
              <form
                className="flex min-w-0 flex-wrap items-center gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  void createFolder();
                }}
              >
                <Input
                  autoFocus
                  required
                  maxLength={255}
                  aria-label={t('fs.mkdir')}
                  placeholder={t('fs.namePlaceholder')}
                  value={newFolder}
                  className="min-w-0 flex-1 basis-36"
                  onChange={(e) => setNewFolder(e.target.value)}
                />
                <Button
                  size="sm"
                  disabled={
                    !newFolder ||
                    loading ||
                    newFolder.includes('/') ||
                    ['.', '..'].includes(newFolder)
                  }
                  type="submit"
                >
                  {t('common.create')}
                </Button>
                <Button
                  size="sm"
                  type="button"
                  variant="ghost"
                  onClick={() => setNewFolder(undefined)}
                >
                  {t('common.cancel')}
                </Button>
              </form>
            )}
            {listing?.mounted && (
              <p className="text-xs text-amber-700 dark:text-amber-300">
                {t('containers.filesMounted')}
              </p>
            )}
            {listing?.truncated && (
              <p className="text-xs text-muted-foreground">{t('containers.filesPartial')}</p>
            )}
            {error && (
              <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
                <span className="break-all text-destructive">{error}</span>
                <Button size="xs" variant="outline" onClick={directory.retry}>
                  {t('containers.retry')}
                </Button>
                {!listing && (
                  <Button size="xs" variant="outline" onClick={() => directory.load('/')}>
                    {t('containers.filesInitialRoot')}
                  </Button>
                )}
              </div>
            )}
          </div>
          <fieldset
            className="flex min-h-0 min-w-0 flex-1 flex-col border-t"
            aria-busy={loading}
            disabled={loading}
          >
            <FilesTable
              directory={directory}
              open={open}
              remove={operations.remove}
              download={operations.download}
            />
          </fieldset>
        </fieldset>
        <OperationStatus operations={operations} />
        <DialogPresence>
          {editing && (
            <ContainerFileEditor
              key={editing.path}
              entry={editing}
              client={client}
              close={() => setEditing(undefined)}
              saved={() => {
                setEditing(undefined);
                directory.refresh();
              }}
              download={() => {
                setEditing(undefined);
                operations.download(editing);
              }}
            />
          )}
        </DialogPresence>
      </DialogContent>
    </Dialog>
  );
}
