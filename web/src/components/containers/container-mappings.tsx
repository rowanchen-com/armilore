import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { CaretLeft, CaretRight, Plus } from '@phosphor-icons/react';
import { useI18n } from '@/hooks/use-i18n';
import type { AgentTarget } from '@/lib/agent-target';
import { dockerDetail } from '@/lib/docker/api';
import {
  validMountPath,
  type MappingDraft,
  type MappingIssue,
  type ContainerTools,
  type MountDraft,
} from '@/lib/docker/mappings';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { MountFields, PortFields } from './container-mapping-fields';
import { OptionSection } from './container-options';
import { errorMessage } from '@/lib/api';

type ImageDefaults = {
  Ports?: Record<string, unknown> | null;
  Volumes?: Record<string, unknown> | null;
};
type Props = {
  draft: MappingDraft;
  onChange: (next: MappingDraft) => void;
  image: string;
  node?: AgentTarget;
  tools: ContainerTools;
  isolated: boolean;
  issue?: MappingIssue;
  portsEnabled?: boolean;
  existingMounts?: ReactNode;
};

function useImageDefaults(image: string, node?: AgentTarget) {
  const [result, setResult] = useState<{
    image: string;
    node?: AgentTarget;
    data?: ImageDefaults;
    error?: string;
  }>();
  useEffect(() => {
    if (!image) return;
    const controller = new AbortController();
    const signal = controller.signal;
    dockerDetail<ImageDefaults>('image', image, node, signal)
      .then((data) => {
        if (!signal.aborted) setResult({ image, node, data });
      })
      .catch((err) => {
        if (!signal.aborted) setResult({ image, node, error: errorMessage(err) });
      });
    return () => controller.abort();
  }, [image, node]);
  if (result?.image === image && result.node === node) return result;
}

export function ContainerMappings({
  draft,
  onChange,
  image,
  node,
  tools,
  isolated,
  issue,
  portsEnabled = true,
  existingMounts,
}: Props) {
  const { t } = useI18n();
  const next = useRef(0);
  const { ports, mounts, publishAll } = draft;
  const hints = useImageDefaults(image, node);
  const exposed = useMemo(
    () =>
      Object.keys(hints?.data?.Ports ?? {})
        .filter((key) => /^\d{1,5}\/(tcp|udp|sctp)$/.test(key) && (tools || !key.endsWith('/sctp')))
        .sort((a, b) => parseInt(a, 10) - parseInt(b, 10)),
    [hints, tools],
  );
  const volumes = useMemo(
    () => Object.keys(hints?.data?.Volumes ?? {}).filter(validMountPath),
    [hints],
  );
  function addPort(spec = '/tcp') {
    const [container, protocol] = spec.split('/');
    const port = { id: ++next.current, host: '', container, protocol, address: '127.0.0.1' };
    onChange({ ...draft, ports: [...ports, port] });
  }
  function addMount(mount = '') {
    const item: MountDraft = {
      id: ++next.current,
      type: 'volume',
      size: '64',
      mode: '1777',
      source: '',
      mount,
      readonly: false,
      noCopy: false,
      propagation: '',
    };
    onChange({ ...draft, mounts: [...mounts, item] });
  }
  return (
    <>
      {hints?.error && (
        <p className="text-xs text-destructive [overflow-wrap:anywhere]">{hints.error}</p>
      )}
      {portsEnabled && (
        <OptionSection title={t('containers.ports')} open>
          {isolated ? (
            <p className="text-xs text-muted-foreground">{t('containers.noNetworkPorts')}</p>
          ) : (
            <>
              {tools && (
                <label className="flex cursor-pointer items-center gap-2 text-sm font-medium select-none">
                  <Switch
                    size="sm"
                    checked={publishAll}
                    onCheckedChange={(value) => onChange({ ...draft, publishAll: value })}
                  />
                  {t('containers.publishAll')}
                </label>
              )}
              {publishAll ? (
                <p className="rounded-md border bg-muted/50 px-3 py-2 text-xs">
                  {t('containers.publishWarning')}
                </p>
              ) : (
                <>
                  {ports.map((row) => (
                    <div key={row.id} data-mapping={row.id} className="grid min-w-0 gap-1.5">
                      <PortFields
                        advanced={!!tools}
                        row={row}
                        change={(patch) =>
                          onChange({
                            ...draft,
                            ports: ports.map((item) =>
                              item.id === row.id ? { ...item, ...patch } : item,
                            ),
                          })
                        }
                        remove={() =>
                          onChange({ ...draft, ports: ports.filter((item) => item.id !== row.id) })
                        }
                      />
                      {issue?.id === row.id && (
                        <p role="alert" className="text-xs text-destructive">
                          {t(issue.reason)}
                        </p>
                      )}
                    </div>
                  ))}
                  {tools && ports.length > 0 && (
                    <p className="text-xs text-muted-foreground">{t('containers.portRangeHint')}</p>
                  )}
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={ports.length >= 64}
                      onClick={() => addPort()}
                    >
                      <Plus />
                      {t('containers.addPort')}
                    </Button>
                    <ImageSuggestions
                      key={image}
                      items={exposed}
                      add={addPort}
                      disabled={(key) =>
                        ports.length >= 64 ||
                        ports.some((row) => row.container + '/' + row.protocol === key)
                      }
                    />
                  </div>
                </>
              )}
            </>
          )}
        </OptionSection>
      )}
      <OptionSection title={t('containers.bindings')} open>
        {existingMounts}
        {mounts.map((row) => (
          <div key={row.id} data-mapping={row.id} className="grid min-w-0 gap-2 border-b pb-3">
            <MountFields
              tools={tools}
              node={node}
              row={row}
              change={(patch) =>
                onChange({
                  ...draft,
                  mounts: mounts.map((item) => (item.id === row.id ? { ...item, ...patch } : item)),
                })
              }
              remove={() =>
                onChange({ ...draft, mounts: mounts.filter((item) => item.id !== row.id) })
              }
            />
            {issue?.id === row.id && (
              <p role="alert" className="text-xs text-destructive">
                {t(issue.reason)}
              </p>
            )}
          </div>
        ))}
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={mounts.length >= 64}
            onClick={() => addMount()}
          >
            <Plus />
            {t('dk.addMount')}
          </Button>
          <ImageSuggestions
            key={image}
            items={volumes}
            add={addMount}
            disabled={(path) => mounts.length >= 64 || mounts.some((item) => item.mount === path)}
          />
        </div>
      </OptionSection>
    </>
  );
}

// Images may expose entire port ranges. Render a bounded number of choices.
function ImageSuggestions({
  items,
  add,
  disabled,
}: {
  items: string[];
  add: (item: string) => void;
  disabled: (item: string) => boolean;
}) {
  const { t } = useI18n();
  const [index, setIndex] = useState(0);
  if (!items.length) return null;
  const size = 6;
  const pages = Math.ceil(items.length / size);
  const page = Math.min(index, pages - 1);
  return (
    <>
      <span className="text-xs text-muted-foreground">{t('containers.imageDefaults')}</span>
      {items.slice(page * size, (page + 1) * size).map((item) => (
        <Button
          type="button"
          key={item}
          title={item}
          size="xs"
          variant="secondary"
          className="max-w-full min-w-0"
          onClick={() => add(item)}
          disabled={disabled(item)}
        >
          <Plus />
          <span className="truncate">{item}</span>
        </Button>
      ))}
      {pages > 1 && (
        <div className="inline-flex items-center gap-1 text-xs tabular-nums">
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={t('common.previousPage')}
            disabled={!page}
            onClick={() => setIndex(page - 1)}
          >
            <CaretLeft />
          </Button>
          {page + 1} / {pages}
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={t('common.nextPage')}
            disabled={page + 1 >= pages}
            onClick={() => setIndex(page + 1)}
          >
            <CaretRight />
          </Button>
        </div>
      )}
    </>
  );
}
