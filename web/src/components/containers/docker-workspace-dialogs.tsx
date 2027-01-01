import { lazy, Suspense, useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  DialogPresence,
  Dialog,
  DialogContent,
  DialogTitle,
  DialogHeader,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import { Spinner } from '@/components/ui/spinner';
import { useI18n } from '@/hooks/use-i18n';
import type { AgentTarget } from '@/lib/agent-target';
import type { DockerList } from '@/lib/docker/api';
import type { DockerResource, DockerRow } from '@/lib/docker/resources';
import { BatchImageDialog } from './batch-image-dialog';
import { ComposeArchives } from './compose-archives';
import { ComposeServices } from './compose-services';
import { ComposeTemplatesDialog } from './compose-templates-dialog';
import { ContainerCommit } from './container-commit';
import { ContainerExecDialog } from './container-exec-dialog';
import { ContainerPortsDialog } from './container-ports';
import { ContainerReplacement } from './container-replacement';
import { DockerDetail } from './docker-detail';
import { DockerEditor } from './docker-editor';
import { DockerPruneDialog } from './docker-prune-dialog';
import { ImageCheckDialog } from './image-check-dialog';
import { ImageDialog } from './image-dialog';
import { RegistryDialog } from './registry-dialog';
import type { useDockerDialogs } from './use-docker-dialogs';
import type { useDockerTask } from './use-docker-task';
import { VolumeSnapshots } from './volume-snapshots';
import { VolumeSwitch } from './volume-switch';

const ContainerFiles = lazy(() =>
  import('./container-files').then((module) => ({ default: module.ContainerFiles })),
);
const ComposeEditor = lazy(() => import('./compose-editor'));

interface Props {
  tab?: DockerResource;
  node?: AgentTarget;
  localAdmin: boolean;
  result?: DockerList;
  warning: boolean;
  rows: DockerRow[];
  saving: boolean;
  tasks: ReturnType<typeof useDockerTask>;
  dialogs: ReturnType<typeof useDockerDialogs>;
  switchTab: (tab: DockerResource) => void;
}

export function DockerWorkspaceDialogs({
  tab,
  node,
  localAdmin,
  result,
  warning,
  rows,
  saving,
  tasks,
  dialogs,
  switchTab,
}: Props) {
  const { t } = useI18n();
  const { task, setTask, submit, pending, active } = tasks;
  const {
    removing,
    setRemoving,
    volumeSwitch,
    setVolumeSwitch,
    commit,
    setCommit,
    replacement,
    setReplacement,
    imageOp,
    setImageOp,
    editor,
    setEditor,
    detail,
    setDetail,
    execTarget,
    setExecTarget,
    fileTarget,
    setFileTarget,
    project,
    setProject,
    serviceFocus,
    ports,
    setPorts,
    imageChecks,
    batchImages,
    setBatchImages,
    prune,
    setPrune,
    registries,
    setRegistries,
    archivesOpen,
    setArchivesOpen,
    snapshotsOpen,
    setSnapshotsOpen,
    templatesOpen,
    setTemplatesOpen,
  } = dialogs;
  const [force, setForce] = useState(false);
  function closeRemove() {
    setRemoving(undefined);
    setForce(false);
  }

  return (
    <>
      <DialogPresence>
        {volumeSwitch && (
          <VolumeSwitch
            key={[node?.id, node?.binding, volumeSwitch.source].join(':')}
            choice={volumeSwitch}
            node={node}
            pending={pending}
            submit={submit}
            close={() => setVolumeSwitch(undefined)}
            onQueued={() => {
              setVolumeSwitch(undefined);
              switchTab('containers');
            }}
          />
        )}
      </DialogPresence>
      <DialogPresence>
        {snapshotsOpen && (
          <VolumeSnapshots
            key={[node?.id, node?.binding].join(':')}
            node={node}
            pending={pending}
            submit={submit}
            onRestored={result?.volume_switch ? setVolumeSwitch : undefined}
            volumes={rows}
            close={() => setSnapshotsOpen(false)}
          />
        )}
      </DialogPresence>
      <DialogPresence>
        {removing && (
          <Dialog
            open
            onOpenChange={(open) => {
              if (!open) closeRemove();
            }}
          >
            <DialogContent className="sm:max-w-md">
              <DialogHeader>
                <DialogTitle className="break-all">
                  {t('common.delete')} · {node && node.name + ' / '}
                  {removing.name}
                </DialogTitle>
                <DialogDescription>{t('containers.removeWarning')}</DialogDescription>
              </DialogHeader>
              {removing.running && (
                <label className="flex cursor-pointer items-start gap-2 text-sm">
                  <input
                    type="checkbox"
                    className="mt-0.5 size-4 accent-destructive"
                    checked={force}
                    onChange={(e) => setForce(e.target.checked)}
                  />
                  <span>
                    {t('containers.forceRemove')}
                    <span className="block text-xs text-muted-foreground">
                      {t('containers.killHint')}
                    </span>
                  </span>
                </label>
              )}
              <DialogFooter>
                <Button variant="outline" onClick={closeRemove}>
                  {t('common.cancel')}
                </Button>
                <Button
                  variant="destructive"
                  disabled={(removing.running && !force) || active?.ids.has(removing.target)}
                  onClick={() => {
                    void submit({
                      action: 'container.remove',
                      target: removing.target,
                      confirm: removing.target,
                      ...(force ? { force: true } : {}),
                    });
                    closeRemove();
                  }}
                >
                  {t('common.delete')}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        )}
      </DialogPresence>
      <DialogPresence>
        {ports && (
          <ContainerPortsDialog
            row={ports}
            local={!node && !!result?.writable && !warning}
            close={() => setPorts(undefined)}
          />
        )}
      </DialogPresence>
      <DialogPresence>
        {fileTarget && (
          <Suspense
            fallback={
              <Dialog
                open
                onOpenChange={(open) => {
                  if (!open) setFileTarget(undefined);
                }}
              >
                <DialogContent className="max-w-sm">
                  <DialogTitle>{t('containers.files')}</DialogTitle>
                  <div className="flex items-center gap-2 text-sm" role="status">
                    <Spinner />
                    {t('common.loading')}
                  </div>
                </DialogContent>
              </Dialog>
            }
          >
            <ContainerFiles
              key={[node?.id, node?.binding, fileTarget.target].join(':')}
              {...fileTarget}
              node={node}
              close={() => setFileTarget(undefined)}
            />
          </Suspense>
        )}
      </DialogPresence>
      <DialogPresence>
        {imageChecks.dialog && (
          <ImageCheckDialog
            key={imageChecks.host?.task?.id ?? 0}
            host={imageChecks.host}
            rows={imageChecks.dialog.rows}
            node={node}
            submit={submit}
            pending={pending || warning}
            compose={result?.compose_services ? setProject : undefined}
            close={imageChecks.close}
          />
        )}
      </DialogPresence>
      <DialogPresence>
        {batchImages && (
          <BatchImageDialog
            selected={batchImages}
            node={node}
            submit={submit}
            pending={pending}
            close={() => setBatchImages(undefined)}
          />
        )}
      </DialogPresence>
      <DialogPresence>
        {replacement && (
          <ContainerReplacement
            key={replacement.id}
            target={replacement.id}
            edit={replacement.edit}
            tools={result?.container_tools}
            task={task}
            node={node}
            submit={submit}
            close={() => setReplacement(undefined)}
            pending={pending}
          />
        )}
      </DialogPresence>
      <DialogPresence>
        {commit && (
          <ContainerCommit
            key={commit}
            target={commit}
            backup={result?.image_tools?.backup}
            queued={() => setProject(undefined)}
            node={node}
            pending={pending}
            submit={submit}
            close={() => setCommit(undefined)}
          />
        )}
      </DialogPresence>
      <DialogPresence>
        {imageOp && (
          <ImageDialog
            operation={imageOp}
            node={node}
            submit={submit}
            pending={pending}
            close={() => setImageOp(undefined)}
            paths={result?.image_tools}
          />
        )}
      </DialogPresence>
      <DialogPresence>
        {prune && (
          <DockerPruneDialog
            key={prune}
            action={prune}
            node={node}
            submit={submit}
            pending={pending}
            close={() => setPrune(undefined)}
          />
        )}
      </DialogPresence>
      <DialogPresence>
        {archivesOpen && (
          <ComposeArchives
            node={node}
            select={(target) => {
              setArchivesOpen(false);
              setEditor({ action: 'compose.save', target, archived: true });
            }}
            close={() => setArchivesOpen(false)}
          />
        )}
      </DialogPresence>
      <DialogPresence>
        {editor?.action === 'compose.save' ? (
          <Suspense fallback={<p role="status">{t('common.loading')}</p>}>
            <ComposeEditor
              key={node?.binding}
              canApply={!!result?.compose_history}
              task={task}
              node={node}
              editor={editor}
              submit={submit}
              close={() => setEditor(undefined)}
              busy={pending}
            />
          </Suspense>
        ) : (
          editor &&
          result?.writable && (
            <DockerEditor
              task={task}
              node={node}
              tools={result.container_tools}
              interfaces={result.interfaces}
              editor={editor}
              submit={submit}
              close={() => setEditor(undefined)}
              busy={pending}
            />
          )
        )}
      </DialogPresence>
      <DialogPresence>
        {project && (
          <ComposeServices
            key={project}
            project={project}
            focus={serviceFocus}
            edit={() => {
              setProject(undefined);
              switchTab('compose');
              setEditor({ action: 'compose.save', target: project });
            }}
            node={node}
            managed={
              !!result?.writable &&
              (tab === 'containers' || !!rows.find((row) => row.Name === project)?.Managed)
            }
            commit={result?.writable && result.image_tools?.commit ? setCommit : undefined}
            paused={!!detail || !!execTarget || !!commit}
            busy={pending}
            task={task}
            dismissTask={() => setTask(undefined)}
            submit={submit}
            view={setDetail}
            terminal={!node || result?.terminal ? setExecTarget : undefined}
            close={() => setProject(undefined)}
          />
        )}
      </DialogPresence>
      <DialogPresence>
        {detail && (
          <DockerDetail
            logTools={result?.log_tools}
            key={[node?.binding, detail.kind, detail.target, detail.service, detail.member].join(
              ':',
            )}
            node={node}
            detail={detail}
            close={() => setDetail(undefined)}
          />
        )}
      </DialogPresence>
      <DialogPresence>
        {execTarget && (!node || result?.terminal) && (
          <ContainerExecDialog
            node={node}
            target={execTarget.target}
            name={execTarget.name}
            onClose={() => setExecTarget(null)}
          />
        )}
      </DialogPresence>
      {localAdmin && (
        <>
          <DialogPresence>
            {registries && (
              <RegistryDialog
                close={() => setRegistries(false)}
                pull={(prefix) => {
                  setRegistries(false);
                  switchTab('images');
                  setEditor({ action: 'image.pull', value: prefix });
                }}
              />
            )}
          </DialogPresence>
          <DialogPresence>
            {templatesOpen && (
              <ComposeTemplatesDialog
                writable={!pending && !saving && !warning && (!tab || !!result?.writable)}
                onClose={() => setTemplatesOpen(false)}
                onSelect={(name, yaml) => {
                  setTemplatesOpen(false);
                  switchTab('compose');
                  setEditor({ action: 'compose.save', value: name, yaml });
                }}
              />
            )}
          </DialogPresence>
        </>
      )}
    </>
  );
}
