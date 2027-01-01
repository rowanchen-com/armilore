import { useState } from 'react';
import type { AgentTarget } from '@/lib/agent-target';
import type { DockerList } from '@/lib/docker/api';
import type { DockerResource, DockerRow, PruneAction } from '@/lib/docker/resources';
import { useDockerActions } from './use-docker-actions';
import type { useDockerTask } from './use-docker-task';
import { useImageChecks } from './use-image-checks';

export function useDockerDialogs(
  tab: DockerResource | undefined,
  result: DockerList | undefined,
  node: AgentTarget | undefined,
  submit: ReturnType<typeof useDockerTask>['submit'],
  reload: () => void,
) {
  const [ports, setPorts] = useState<DockerRow>();
  const imageChecks = useImageChecks(
    !node && tab === 'containers' && !!result?.writable && !!result.container_tools?.image_check,
  );
  const [batchImages, setBatchImages] = useState<DockerRow[]>();
  const [prune, setPrune] = useState<PruneAction>();
  const [registries, setRegistries] = useState(false);
  const [archivesOpen, setArchivesOpen] = useState(false);
  const [snapshotsOpen, setSnapshotsOpen] = useState(false);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const actions = useDockerActions(tab, result, node, submit, reload, setPorts);
  const [serviceFocus, setServiceFocus] = useState<string>();

  function setProject(name?: string, service?: string) {
    setServiceFocus(service);
    actions.setProject(name);
  }

  // Background refresh must not replace the target of an open dialog.
  const open = !!(
    actions.removing ||
    actions.editor ||
    actions.commit ||
    actions.replacement ||
    actions.detail ||
    actions.imageOp ||
    actions.project ||
    actions.execTarget ||
    actions.fileTarget ||
    actions.volumeSwitch ||
    batchImages ||
    imageChecks.dialog ||
    ports ||
    registries ||
    archivesOpen ||
    snapshotsOpen ||
    templatesOpen ||
    prune
  );

  return {
    ...actions,
    open,
    setProject,
    serviceFocus,
    imageChecks,
    ports,
    setPorts,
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
  };
}
