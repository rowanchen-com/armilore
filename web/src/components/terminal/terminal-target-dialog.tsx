import { useState } from 'react';
import { ArrowsClockwise } from '@phosphor-icons/react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Button } from '@/components/ui/button';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useDockerInventory } from '@/components/containers/use-docker-inventory';
import { useI18n } from '@/hooks/use-i18n';
import { useNodeDirectory } from '@/hooks/use-node-directory';
import { isAgentTarget, type AgentTarget } from '@/lib/agent-target';

export interface TerminalTarget {
  label: string;
  ssh?: number;
  revision?: number;
  node?: AgentTarget;
  container?: string;
  shell?: string;
}

type Connect = (target: TerminalTarget) => void;

function ContainerPicker({ node, onConnect }: { node?: AgentTarget; onConnect: Connect }) {
  const { t } = useI18n();
  const [refresh, reload] = useState(0);
  const { loading, result, warning } = useDockerInventory('containers', refresh, node);
  const [id, select] = useState('');
  const [shell, setShell] = useState('/bin/sh');
  const options = (result?.containers ?? []).filter((row) => row.State === 'running' && row.ID);
  const selected = options.find((row) => row.ID === id);
  const error =
    warning ||
    result?.error ||
    (result && !result.available
      ? t('containers.dockerUnavailable')
      : result && !(node ? result.terminal : result.writable)
        ? node
          ? t('agx.terminalDisabled')
          : t('sysx.storageReadOnly')
        : '');
  return (
    <>
      <div className="flex items-center gap-2">
        <NativeSelect
          className="min-w-0 flex-1"
          aria-label={t('nav.containers')}
          disabled={!!error || !options.length}
          value={selected?.ID ?? ''}
          onChange={(e) => select(e.target.value)}
        >
          <NativeSelectOption disabled value="">
            {loading
              ? t('common.loading')
              : options.length || error
                ? t('nav.containers')
                : t('term.noContainers')}
          </NativeSelectOption>
          {options.map((row) => (
            <NativeSelectOption key={row.ID} value={row.ID}>
              {row.Names || row.Name || row.ID} · {row.Image}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <Button
          variant="outline"
          size="icon"
          disabled={loading}
          aria-label={t('common.refresh')}
          onClick={() => reload((v) => v + 1)}
        >
          <ArrowsClockwise />
        </Button>
      </div>
      {error && (
        <p role="alert" className="break-words text-sm text-destructive">
          {error}
        </p>
      )}
      <label className="flex items-center gap-3">
        Shell
        <NativeSelect value={shell} onChange={(e) => setShell(e.target.value)}>
          {['/bin/sh', '/bin/bash', '/bin/ash', '/bin/zsh'].map((value) => (
            <NativeSelectOption key={value} value={value}>
              {value}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </label>
      <div className="flex justify-end">
        <Button
          disabled={!selected || !!error}
          onClick={() => {
            if (selected?.ID)
              onConnect({
                node,
                container: selected.ID,
                shell,
                label:
                  (node ? node.name + ' · ' : '') +
                  (selected.Names || selected.Name || selected.ID),
              });
          }}
        >
          {t('term.newTab')}
        </Button>
      </div>
    </>
  );
}

export function TerminalTargetDialog({
  initial,
  onConnect,
  onClose,
}: {
  initial?: AgentTarget;
  onConnect: Connect;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const directory = useNodeDirectory(true, 'terminal');
  const [id, select] = useState(initial?.id ?? 0);
  const [kind, setKind] = useState('host');
  const nodes = directory.nodes.filter(isAgentTarget);
  const target = nodes.find((n) => n.id === id);
  const host = target?.name ?? t('agx.localNode');
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t('term.newTab')}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <label className="block space-y-1.5">
            <span className="text-sm font-medium">{t('term.sessionTarget')}</span>
            <NativeSelect value={String(id)} onChange={(e) => select(Number(e.target.value))}>
              <NativeSelectOption value="0">{t('agx.localNode')}</NativeSelectOption>
              {id !== 0 && !target && (
                <NativeSelectOption disabled value={String(id)}>
                  {directory.loading ? t('common.loading') : t('common.disconnected')}
                </NativeSelectOption>
              )}
              {nodes.map((n) => (
                <NativeSelectOption key={n.id} value={String(n.id)}>
                  {n.name} · {n.host}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </label>
          {directory.error && (
            <div role="alert" className="text-sm text-destructive">
              {directory.error}{' '}
              <Button size="xs" variant="outline" onClick={() => void directory.reload()}>
                {t('common.refresh')}
              </Button>
            </div>
          )}
          <Tabs value={kind} onValueChange={setKind}>
            <TabsList className="w-full">
              <TabsTrigger value="host">{t('nav.terminal')}</TabsTrigger>
              <TabsTrigger value="container">{t('nav.containers')}</TabsTrigger>
            </TabsList>
          </Tabs>
          {(id === 0 || target) &&
            (kind === 'container' ? (
              <ContainerPicker
                key={target?.binding ?? 'local'}
                node={target}
                onConnect={onConnect}
              />
            ) : (
              <div className="flex justify-end">
                <Button onClick={() => onConnect({ node: target, label: host })}>
                  {t('term.newTab')}
                </Button>
              </div>
            ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
