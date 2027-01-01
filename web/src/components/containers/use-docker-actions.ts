import type { VolumeChoice } from './volume-switch';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { containerPorts, proxyLink } from '@/lib/docker/ports';
import { toast } from 'sonner';
import { useConfirm } from '@/hooks/use-confirm';
import { useI18n } from '@/hooks/use-i18n';
import type { AgentTarget } from '@/lib/agent-target';
import { errorMessage } from '@/lib/api';
import { formTitles, type Operation, type Editor } from '@/lib/docker/forms';
import {
  containerActions,
  type DockerResource,
  type DockerRow as Row,
} from '@/lib/docker/resources';
import { type Detail, dockerDetail, type DockerList } from '@/lib/docker/api';
import type { MessageKey } from '@/lib/i18n';
import type { ImageOperation } from './image-dialog';
import { projectDocument } from './compose-document';

export type Command = {
  label: string;
  run: () => void;
  danger?: boolean;
  detail?: Detail['kind'];
  lifecycle?: boolean;
};

const warnings: Partial<Record<string, MessageKey>> = {
  kill: 'containers.killHint',
  'image.push': 'dk.pushHint',
  'compose.down': 'containers.downWarning',
  'compose.remove': 'containers.removeProjectHint',
  'compose.up': 'containers.trusted',
};
export function useDockerActions(
  tab: DockerResource | undefined,
  result: DockerList | undefined,
  node: AgentTarget | undefined,
  submit: (req: Operation) => Promise<boolean>,
  reload: () => void,
  openPorts: (row: Row) => void,
) {
  const { t } = useI18n();
  const confirm = useConfirm();
  const navigate = useNavigate();
  const [removing, setRemoving] = useState<{ target: string; name: string; running: boolean }>();
  const [imageOp, setImageOp] = useState<ImageOperation>();
  const [editor, setEditor] = useState<Editor>();
  const [detail, setDetail] = useState<Detail>();
  const [execTarget, setExecTarget] = useState<{ target: string; name: string } | null>(null);
  const [fileTarget, setFileTarget] = useState<{ target: string; name: string }>();
  const [commit, setCommit] = useState<string>();
  const [replacement, setReplacement] = useState<{ id: string; edit: boolean }>();
  const [project, setProject] = useState<string>();
  const [volumeSwitch, setVolumeSwitch] = useState<VolumeChoice>();

  function actions(row: Row, name: string): Command[] {
    if (!tab || !result || (!result.writable && (!node || tab === 'compose'))) return [];
    const list: Command[] = [];
    const id = tab === 'containers' ? row.ID || name : name;
    const show = (kind: Detail['kind']) =>
      list.push({
        detail: kind,
        label: t(
          kind === 'logs' || kind === 'compose_logs'
            ? 'containers.logs'
            : kind === 'stats'
              ? 'containers.stats'
              : 'containers.inspect',
        ),
        run: () => setDetail({ kind, name, target: id }),
      });
    const edit = (action: Editor['action'], label: MessageKey = formTitles[action]) =>
      list.push({ label: t(label), run: () => setEditor({ action, target: id, name }) });
    const op = (action: string, key: MessageKey, ask = true, lifecycle = false) => {
      const danger =
        action.endsWith('.remove') ||
        action === 'compose.down' ||
        action === 'image.push' ||
        action === 'kill';
      const label = t(key);
      const warning = warnings[action] ?? (danger ? 'containers.removeWarning' : undefined);
      list.push({
        label,
        lifecycle,
        danger,
        run: async () => {
          let revisions;
          let description = warning ? t(warning) : undefined;
          if (action === 'volume.remove') {
            try {
              const info = await dockerDetail<{
                Revision?: string;
                Mountpoint?: string;
                Consumers?: unknown[];
              }>('volume', id, node);
              if (
                !info.Revision ||
                (row.Revision && row.Revision !== info.Revision) ||
                info.Consumers?.length
              ) {
                toast.error(t('containers.volumeChanged'));
                reload();
                return;
              }
              revisions = { revision: info.Revision };
              description = [t('containers.removeVolumeWarning'), info.Mountpoint]
                .filter(Boolean)
                .join('\n');
            } catch (e) {
              toast.error(errorMessage(e));
              return;
            }
          }
          if (action === 'compose.remove') {
            try {
              const current = await projectDocument(id, node);
              if (current.archived || !current.revision || current.env_revision === undefined) {
                toast.error(t('containers.projectChanged'));
                reload();
                return;
              }
              revisions = { revision: current.revision, env_revision: current.env_revision };
            } catch (e) {
              toast.error(errorMessage(e));
              return;
            }
          }
          if (
            ask &&
            !(await confirm({
              title: (node ? node.name + ' · ' : '') + label + ' · ' + name,
              description,
              destructive: danger,
              confirmText: label,
            }))
          )
            return;
          await submit({ action, target: id, confirm: danger ? id : '', ...revisions });
        },
      });
    };
    if (tab === 'compose' && (row.Deployed || row.Protected) && result.compose_services) {
      list.push({
        label: t('containers.services'),
        run: () => setProject(name),
      });
    }
    const basic = !!node && !result.manage && tab !== 'compose';
    if (basic && tab !== 'containers') {
      if (tab === 'networks') show('network');
      if (tab === 'volumes') show('volume');
      return list;
    }
    if (tab === 'containers') {
      const running = row.State === 'running';
      show('logs');
      if (running) {
        if (!node || result.terminal)
          list.push({
            label: t('dk.execTerminal'),
            run: () => setExecTarget({ target: id, name: node ? node.name + ' · ' + name : name }),
          });
        show('stats');
        if (result.writable && result.container_files && row.ID && !row.Protected) {
          list.push({
            label: t('containers.files'),
            run: () => setFileTarget({ target: id, name }),
          });
        }
        if (!node && row.Ports) {
          const links = new Map<string, number>();
          for (const mapping of containerPorts(row.Ports)) {
            const link = proxyLink(mapping);
            if (link) links.set(link.href, link.published);
          }
          if (links.size > 1) {
            list.push({ label: t('containers.proxy'), run: () => openPorts(row) });
          } else if (links.size === 1) {
            const [[href, port]] = links;
            list.push({
              label: t('containers.proxy') + ' · ' + port,
              run: () => navigate(href),
            });
          }
        }
      }
      show('inspect');
      if (row.Protected) return list;
      if (!basic) {
        if (
          result.image_tools?.commit &&
          result.writable &&
          row.ID &&
          ['created', 'paused', 'running', 'exited'].includes(row.State || '')
        ) {
          list.push({ label: t('containers.commit'), run: () => setCommit(id) });
        }
        if (
          result.replacements &&
          row.ID &&
          !row.ComposeProject &&
          ['running', 'created', 'exited'].includes(row.State || '')
        ) {
          if (result.container_tools?.reconfigure) {
            list.push({
              label: t('containers.reconfigure'),
              run: () => setReplacement({ id, edit: true }),
            });
          }
          list.push({
            label: t('containers.replace'),
            run: () => setReplacement({ id, edit: false }),
          });
        }
        edit('update');
        edit('rename');
      }
      for (const [action, key, states] of containerActions) {
        if (!states.some((state) => row.State === state)) continue;
        if (basic && (!['start', 'stop', 'restart'].includes(action) || row.State === 'restarting'))
          continue;
        if (action === 'remove') continue;
        op(action, key, action === 'kill', true);
      }
      if (
        !basic &&
        row.ID &&
        ['created', 'running', 'exited', 'dead', 'paused', 'restarting'].includes(row.State || '')
      ) {
        list.push({
          label: t('common.delete'),
          danger: true,
          run: () =>
            setRemoving({
              target: id,
              name,
              running: ['running', 'paused', 'restarting'].includes(row.State || ''),
            }),
        });
      }
    } else if (tab === 'images') {
      list.push({
        label: t('containers.use'),
        run: () => setEditor({ action: 'container.create', value: name }),
      });
      show('image');
      if (result.image_tools && result.writable)
        list.push({
          label: t('containers.imageSave'),
          run: () => setImageOp({ action: 'image.save', target: name, revision: row.ID }),
        });
      list.push({
        label: t(formTitles['image.tag']),
        run: () => setEditor({ action: 'image.tag', target: row.ID || name, name }),
      });
      if (name !== row.ID && name.includes('/') && !name.includes('@')) op('image.push', 'dk.push');
      if (row.Protected) return list;
      if (name !== row.ID) op('image.pull', 'containers.pull', false);
      op('image.remove', 'common.delete');
    } else if (tab === 'networks') {
      show('network');
      if (!['none', 'host'].includes(name)) {
        edit('network.connect');
        edit('network.disconnect');
      }
      if (!row.Reserved && !['bridge', 'none', 'host'].includes(name))
        op('network.remove', 'common.delete');
    } else if (tab === 'volumes') {
      show('volume');
      const revision = row.Revision;
      if (result.writable && result.volume_switch && row.Archivable && row.Usage && revision) {
        list.push({
          label: t('containers.switchVolume'),
          run: () => setVolumeSwitch({ source: name, revision }),
        });
      }
      if (result.writable && result.volume_snapshots && row.Archivable && row.Revision) {
        list.push({
          label: t('containers.volumeBackup'),
          run: async () => {
            if (row.ActiveUsers?.length) {
              toast.info(t('containers.volumeBusy') + ' ' + row.ActiveUsers.join(', '));
              setDetail({ kind: 'volume', name, target: id });
              return;
            }
            if (
              await confirm({
                title: [node?.name, t('containers.volumeBackup'), name].filter(Boolean).join(' · '),
                description: t('containers.volumeBackupHint'),
                confirmText: t('containers.volumeBackup'),
              })
            ) {
              await submit({
                action: 'volume.backup',
                target: id,
                confirm: id,
                revision: row.Revision,
              });
            }
          },
        });
      }
      if (!row.Usage) op('volume.remove', 'common.delete');
    } else if (row.Managed) {
      if (row.Deployed) show('compose_logs');
      if (row.Protected) return list;
      if (!node)
        list.push({
          label: t('bk.composeEntry'),
          run: () => navigate('/backups?compose=' + encodeURIComponent(id)),
        });
      op('compose.up', 'containers.up');
      edit('compose.save', 'common.edit');
      op('compose.pull', 'containers.pull', false);
      if (row.Deployed) {
        if (result.compose_history) op('compose.start', 'containers.start');
        op('compose.stop', 'containers.stop');
        op('compose.restart', 'containers.restart');
        op('compose.down', 'containers.down');
      } else if (result.compose_history) op('compose.remove', 'containers.archiveProject');
    } else if (tab === 'compose' && row.Deployed) {
      show('compose_logs');
    }
    return list;
  }

  return {
    actions,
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
  };
}
