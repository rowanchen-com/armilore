import { useState, type FormEvent } from 'react';
import { ServerPathField } from '@/components/common/server-path-field';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import { useRequestReview } from '@/hooks/use-request-review';
import {
  registryHost,
  registryPath,
  withRegistry,
  type RegistryList,
} from '@/lib/docker/registries';
import { taskAction } from '@/lib/tasks/actions';
import type { DockerList } from '@/lib/docker/api';
import { dockerLines } from '@/lib/docker/forms';
import { expectedSha256 } from '@/lib/files/checksum';
import { Sha256Field } from '@/components/common/sha256-field';
import { ArchivePicker } from '@/components/common/archive-picker';
import { TaskUploadStatus } from '@/components/common/task-upload-status';
import { useImageUpload } from './use-image-upload';
import { ImageArchiveFields } from './image-archive-fields';
import { ImagePlatform } from './image-platform';
import type { DockerOperationProps } from './use-docker-task';

export function ImagePullFields({ local, initial = '' }: { local: boolean; initial?: string }) {
  const { t } = useI18n();
  const [image, setImage] = useState(initial);
  const [results, setResults] =
    useState<{ Name: string; Description: string; StarCount: string }[]>();
  const [searching, setSearching] = useState(false);
  const [failure, setFailure] = useState('');
  async function search() {
    setSearching(true);
    setFailure('');
    setResults(undefined);
    try {
      setResults(await api.post('/containers/image-search', { query: image.trim() }, true));
    } catch (e) {
      setFailure(errorMessage(e));
    } finally {
      setSearching(false);
    }
  }
  const { review, error, loading } = useRequestReview<RegistryList>(registryPath, local);
  const host = registryHost(image.trim());
  const selected = review?.registries.find((registry) => registry.download_url === host);
  return (
    <>
      {local && (
        <label className="grid gap-1.5 text-sm font-medium">
          {t('dk.registry')}
          <NativeSelect
            disabled={loading}
            value={selected?.download_url ?? ''}
            onChange={(event) => {
              const next = event.target.value;
              setImage(next ? withRegistry(image, next) : image.trim().slice(host.length + 1));
            }}
          >
            <NativeSelectOption value="">{t('dk.registryManual')}</NativeSelectOption>
            {review?.registries.map((entry) => (
              <NativeSelectOption key={entry.id} value={entry.download_url}>
                {entry.name} · {entry.download_url}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          {error && (
            <span role="alert" className="font-normal text-destructive wrap-anywhere">
              {error}
            </span>
          )}
        </label>
      )}
      <label className="grid gap-1.5 text-sm font-medium">
        {t('containers.image')}
        <Input
          autoFocus
          name="target"
          value={image}
          onChange={(event) => setImage(event.target.value)}
          required
          maxLength={512}
          pattern=".*[^\/\s]\s*"
          placeholder="nginx:alpine"
        />
      </label>
      {local && (
        <div className="grid gap-2 text-sm">
          <Button
            type="button"
            className="w-fit"
            variant="outline"
            disabled={searching || !/^\w[\w/-]{0,127}$/.test(image.trim())}
            onClick={() => void search()}
          >
            {searching ? t('common.loading') : t('containers.searchHub')}
          </Button>
          {failure && (
            <p role="alert" className="text-destructive">
              {failure}
            </p>
          )}
          {results && (
            <div className="max-h-52 divide-y overflow-auto rounded-lg border">
              {!results.length && (
                <p className="p-3 text-muted-foreground">{t('common.noResults')}</p>
              )}
              {results.map((r) => (
                <button
                  type="button"
                  key={r.Name}
                  className="grid w-full gap-1 p-2 text-left hover:bg-muted"
                  onClick={() => {
                    setImage(r.Name);
                    setResults(undefined);
                  }}
                >
                  <strong>
                    {r.Name} · ★ {r.StarCount}
                  </strong>
                  <span className="truncate text-muted-foreground">{r.Description}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </>
  );
}

export type ImageOperation =
  | { action: 'image.build' | 'image.load' }
  | { action: 'image.save'; target: string; revision?: string };
type Props = DockerOperationProps & {
  operation: ImageOperation;
  paths: DockerList['image_tools'];
};

export function ImageDialog({ node, operation, submit, close, pending, paths }: Props) {
  const { t } = useI18n();
  const { action } = operation;
  const initialContext = node ? paths?.sites : paths?.docker;
  const backupDir = paths?.backup;
  const label = taskAction(action, t);
  const saving = action === 'image.save';
  const building = action === 'image.build';
  const loading = action === 'image.load';
  const [source, setSource] = useState('server');
  const [path, setPath] = useState('');
  const [customDockerfile, setDockerfile] = useState<string>();
  const dockerfile = customDockerfile ?? (path ? path.replace(/\/+$/, '') + '/Dockerfile' : '');
  const [text, setText] = useState('');
  const upload = loading && source === 'upload';
  const local = useImageUpload();
  const [checksum, setChecksum] = useState('');
  const checkHash = loading && !(upload && local.previous);
  const sha256 = checkHash ? expectedSha256(checksum) : '';
  const busy = pending || local.checking;
  const canClose = !pending && !local.discarding;
  const pausable =
    upload && pending && local.transfer.phase && local.transfer.phase !== 'finishing';
  const name = operation.action === 'image.save' ? operation.target : '';
  async function run(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || sha256 === null) return;
    const data = new FormData(event.currentTarget);
    const value = (key: string) => String(data.get(key) ?? '').trim();
    if (upload) {
      if (!local.file) return;
      if (!local.plan && !local.previous) {
        await local.select(local.file);
        return;
      }
      await submit(
        { action, target: local.file.name },
        { upload: () => local.submit(sha256), onQueued: close },
      );
      return;
    }
    const target = building ? value('tag') : saving ? name : path.split('/').at(-1) || '';
    const options = building
      ? {
          path,
          dockerfile: source === 'editor' ? text : '',
          dockerfile_path: source === 'server' ? dockerfile : '',
          labels: dockerLines(value('labels')),
          build_args: dockerLines(value('build_args')),
          no_cache: data.has('no_cache'),
          pull: data.has('pull'),
        }
      : saving
        ? { path, filename: value('filename') }
        : { path, sha256: sha256 || undefined };
    await submit(
      {
        action,
        target,
        confirm: target,
        revision: operation.action === 'image.save' ? operation.revision : undefined,
        image_options: options,
        platform: value('platform'),
      },
      { onQueued: close },
    );
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && canClose) close();
      }}
    >
      <DialogContent
        showCloseButton={canClose}
        scrollable={false}
        className="flex max-w-xl flex-col p-0"
      >
        <DialogHeader className="m-0 border-b px-5 py-4 pr-12">
          <DialogTitle>
            {label}
            {node && ' · ' + node.name}
          </DialogTitle>
          {saving && (
            <code className="truncate text-sm text-muted-foreground" title={name}>
              {name}
            </code>
          )}
        </DialogHeader>
        <form onSubmit={run} className="flex min-h-0 flex-col">
          <fieldset
            disabled={busy || local.transfer.uncertain}
            className="grid min-h-0 min-w-0 gap-4 overflow-y-auto px-5 py-4 text-sm"
          >
            {building && (
              <>
                <label className="grid gap-1.5">
                  {t('containers.tags')}
                  <Input name="tag" placeholder="my-app:1.0" required autoFocus maxLength={512} />
                </label>
                <ServerPathField
                  label={t('containers.buildContext')}
                  node={node}
                  value={path}
                  onChange={(next) => {
                    setPath(next);
                    setDockerfile(undefined);
                  }}
                  shortcuts={paths ? [paths.docker, paths.sites] : []}
                  directory
                  initial={initialContext}
                />
              </>
            )}
            {(building || (loading && !node)) && (
              <Tabs
                value={source}
                onValueChange={(mode) => {
                  setSource(mode);
                  if (loading) {
                    setChecksum('');
                    local.reset();
                  }
                }}
              >
                <TabsList aria-label={label}>
                  <TabsTrigger value="server">{t('containers.serverFile')}</TabsTrigger>
                  <TabsTrigger value={building ? 'editor' : 'upload'}>
                    {building ? t('containers.editDockerfile') : t('fs.upload')}
                  </TabsTrigger>
                </TabsList>
              </Tabs>
            )}
            {building && (
              <>
                {source === 'server' ? (
                  <ServerPathField
                    label="Dockerfile"
                    node={node}
                    initial={path.startsWith('/') ? path : initialContext}
                    shortcuts={paths ? [paths.docker, paths.sites] : []}
                    value={dockerfile}
                    onChange={setDockerfile}
                    placeholder={(path.replace(/\/+$/, '') || '') + '/Dockerfile'}
                  />
                ) : (
                  <label className="grid gap-1.5">
                    Dockerfile
                    <Textarea
                      value={text}
                      onChange={(e) => setText(e.target.value)}
                      required
                      maxLength={262144}
                      placeholder="FROM …"
                      className="min-h-36 font-mono text-sm"
                      spellCheck={false}
                    />
                  </label>
                )}
                <details>
                  <summary className="cursor-pointer font-medium">
                    {t('containers.buildOptions')}
                  </summary>
                  <div className="mt-3 grid gap-3">
                    <ImagePlatform />
                    <label className="grid gap-1.5">
                      {t('containers.buildArgs')}
                      <Textarea name="build_args" className="font-mono" placeholder="VERSION=1.0" />
                    </label>
                    <label className="grid gap-1.5">
                      {t('containers.labels')}
                      <Textarea
                        name="labels"
                        className="font-mono"
                        placeholder="org.opencontainers.image.title=my-app"
                      />
                    </label>
                    <div className="flex flex-wrap gap-4">
                      <label className="flex items-center gap-2">
                        <input type="checkbox" name="pull" />
                        {t('containers.pullBase')}
                      </label>
                      <label className="flex items-center gap-2">
                        <input type="checkbox" name="no_cache" />
                        {t('containers.noCache')}
                      </label>
                    </div>
                  </div>
                </details>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {t('containers.buildHint')}
                </p>
              </>
            )}
            {saving && (
              <ImageArchiveFields
                name={name}
                node={node}
                backupDir={backupDir}
                path={path}
                setPath={setPath}
              />
            )}
            {loading && (
              <>
                {upload ? (
                  <>
                    <ArchivePicker
                      label={t('containers.dropImage')}
                      file={local.file}
                      onSelect={(file) => {
                        if (local.file && local.file !== file) setChecksum('');
                        void local.select(file);
                      }}
                    />
                    {local.plan?.retry_of && (
                      <p className="text-sm text-muted-foreground">
                        {t('containers.retryLoadHint', { id: local.plan.retry_of })}
                      </p>
                    )}
                  </>
                ) : (
                  <ServerPathField
                    label={t('containers.imageArchive')}
                    node={node}
                    initial={node ? paths?.sites : backupDir}
                    shortcuts={paths ? [paths.backup, paths.docker, paths.sites] : []}
                    value={path}
                    onChange={(next) => {
                      if (path && path !== next) setChecksum('');
                      setPath(next);
                    }}
                  />
                )}
                {checkHash && <Sha256Field value={checksum} onChange={setChecksum} />}
                <p className="text-xs text-muted-foreground">
                  {t('containers.loadHint')}
                  {!upload && <span className="mt-1 block">{t('containers.imageSnapshot')}</span>}
                </p>
              </>
            )}
            {node && !saving && (
              <p className="text-xs text-muted-foreground">{t('containers.managedSource')}</p>
            )}
            {upload && local.file && local.plan && (
              <TaskUploadStatus
                transfer={local.transfer}
                busy={busy}
                review={{ bytes: local.file.size, chunk_size: local.plan.chunk_size }}
                discard={local.discard}
              />
            )}
            {upload && local.error && (
              <p role="alert" className="break-words text-destructive">
                {local.error}
              </p>
            )}
          </fieldset>
          <DialogFooter className="m-0 border-t px-5 py-3">
            <Button
              variant="outline"
              type="button"
              disabled={!canClose && !pausable}
              onClick={() => (pausable ? local.pause() : close())}
            >
              {pausable ? t('fs.uploadPause') : t('common.cancel')}
            </Button>
            <Button type="submit" disabled={busy || sha256 === null || (upload && !local.file)}>
              {upload ? local.label : busy ? t('common.loading') : label}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
