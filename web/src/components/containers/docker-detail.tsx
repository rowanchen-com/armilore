import { lazy, Suspense, useCallback, useMemo, useState } from 'react';
import { ArrowsIn, ArrowsOut } from '@phosphor-icons/react';
import { CopyButton } from '@/components/common/copy-button';
import { RefreshButton } from '@/components/common/refresh-button';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Switch } from '@/components/ui/switch';
import { useI18n } from '@/hooks/use-i18n';
import { useLogFollow } from '@/hooks/use-refresh-preferences';
import { dockerDetail, detailPath, type Detail } from '@/lib/docker/api';
import type { ContainerMember } from '@/lib/docker/resources';
import {
  logRequest,
  type LogDialog,
  type LogQuery,
  type LogResponse,
  type LogTools,
} from '@/lib/docker/logs';
import { type AgentTarget } from '@/lib/agent-target';
import { cn } from '@/lib/utils';
import { DockerLogs } from './docker-logs';
import { DockerInspect, type InspectData } from './docker-inspect';
import type { DockerSample } from './docker-stats';

const DockerStats = lazy(() => import('./docker-stats'));

interface ResponseData extends Record<string, unknown>, InspectData, LogResponse {
  containers?: ContainerMember[];
}

export function DockerDetail({
  node,
  logTools,
  detail,
  close,
}: {
  node?: AgentTarget;
  logTools?: LogTools | null;
  detail: Detail;
  close: () => void;
}) {
  const { t } = useI18n();
  const [member, setMember] = useState<Detail>();
  const { kind, target, name } = member ?? detail;
  const logs = kind === 'logs' || kind === 'compose_logs';
  const stats = kind === 'stats';
  const [full, setFull] = useState(false);
  const [logDialog, setLogDialog] = useState<LogDialog>();
  const {
    polling,
    follow: live,
    setFollow: setLive,
    onFollowChange,
  } = useLogFollow(`containers.${kind}`, stats || logs);
  const [query, setQuery] = useState<LogQuery>({
    tail: 200,
    since: 0,
    member: detail.member || '',
    service: detail.service || '',
  });
  const scoped = !!logTools;
  const request = useMemo(
    () => logRequest(kind, target, query, scoped),
    [kind, target, query, scoped],
  );
  const source = detailPath(request.kind, request.target, request.options);
  const historical = logs && !!query.range;
  const following = (stats || logs) && live && !historical;
  const [response, setResponse] = useState<{ source: string; data: ResponseData }>();
  const [containers, setContainers] = useState<ContainerMember[]>([]);
  const [samples, setSamples] = useState<DockerSample[]>([]);
  const read = useCallback(
    async (get: PollFetcher, signal: AbortSignal) => {
      const data = node
        ? await dockerDetail<ResponseData>(
            request.kind,
            request.target,
            node,
            signal,
            request.options,
          )
        : await get<ResponseData>(source);
      if (signal.aborted) return;
      setResponse({ source, data });
      if (kind === 'compose_logs' && (scoped || !query.member) && data.containers)
        setContainers(data.containers);
      if (kind === 'stats') {
        const time = Date.now() / 1000;
        setSamples((old) => [...old.slice(-119), { time, data }]);
      }
    },
    [node, source, kind, request, scoped, query.member],
  );
  const { loading, loadError, refresh } = usePolling(read, {
    pollMs: polling && (stats || logs) && !historical ? 3000 : 0,
    paused: !!logDialog,
  });
  const data = !loadError && response?.source === source ? response.data : undefined;
  const failure = loadError || data?.error || (data?.missing ? t('logs.memberGone') : undefined);
  const text = data && !logs ? JSON.stringify(data, null, 2) : '';
  const expandTitle = t(full ? 'logs.shrink' : 'logs.expand');
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent
        onEscapeKeyDown={(event) => {
          if (event.target instanceof Element && event.target.closest('[data-log-find="true"]'))
            event.preventDefault();
        }}
        className={cn(
          'max-w-5xl space-y-3',
          logs && 'flex max-h-[92dvh] flex-col [&>:not([data-log-viewer])]:shrink-0',
          full && 'h-[100dvh] max-h-[100dvh] w-screen max-w-none rounded-none border-0',
        )}
      >
        <DialogHeader className="mb-0 flex-row flex-wrap items-center gap-2 space-y-0 pr-8">
          {member && (
            <Button size="sm" variant="outline" onClick={() => setMember(undefined)}>
              {t('containers.backToVolume')}
            </Button>
          )}
          <DialogTitle className="min-w-0 flex-1 truncate" title={name}>
            {t(logs ? 'containers.logs' : stats ? 'containers.stats' : 'containers.inspect')} ·{' '}
            {node && node.name + ' · '}
            {name}
          </DialogTitle>
          {(logs || stats) && !historical && (
            <label className="inline-flex cursor-pointer items-center gap-2 text-sm">
              <Switch checked={live} onCheckedChange={setLive} />
              {t('containers.live')}
            </label>
          )}
          <RefreshButton loading={loading} onClick={refresh} />
          {text && <CopyButton variant="outline" size="sm" showLabel text={text} />}
          <Button
            size="icon-sm"
            variant="ghost"
            title={expandTitle}
            aria-label={expandTitle}
            onClick={() => setFull(!full)}
          >
            {full ? <ArrowsIn /> : <ArrowsOut />}
          </Button>
        </DialogHeader>
        {failure && (
          <p
            role="alert"
            className="max-h-28 overflow-auto break-all whitespace-pre-wrap text-sm text-destructive"
          >
            {failure}
          </p>
        )}
        {logs ? (
          <DockerLogs
            name={name}
            node={node}
            tools={logTools}
            dialog={logDialog}
            setDialog={setLogDialog}
            limited={data?.limited}
            request={request}
            missing={data?.missing}
            project={kind === 'compose_logs'}
            containers={containers}
            query={query}
            onChange={(next) => {
              onFollowChange(true);
              setQuery(next);
            }}
            loading={!data && !failure}
            text={data?.text ?? ''}
            truncated={data?.truncated}
            follow={following}
            onFollowChange={onFollowChange}
            full={full}
          />
        ) : stats && samples.length ? (
          <Suspense fallback={<p>{t('common.loading')}</p>}>
            <DockerStats samples={samples} full={full} />
          </Suspense>
        ) : data && text ? (
          <DockerInspect
            key={source}
            kind={kind}
            data={data}
            text={text}
            full={full}
            inspect={(id, name) => setMember({ kind: 'inspect', target: id, name })}
          />
        ) : (
          !failure && (
            <p className="p-12 text-center text-muted-foreground">{t('common.loading')}</p>
          )
        )}
      </DialogContent>
    </Dialog>
  );
}
