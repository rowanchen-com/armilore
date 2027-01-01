import { useState } from 'react';
import { Link } from 'react-router';
import { Pulse } from '@phosphor-icons/react';
import { AsyncButton } from '@/components/common/async-button';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import { formatTimestamp } from '@/lib/format';
import { daemonPath, type DaemonItem, type ProjectHealth } from '@/lib/daemon-types';
import type { Publication } from './publish';

interface Props {
  item: DaemonItem;
  projects: ReadonlyMap<string, DaemonItem>;
  disabled: boolean;
  onReturn: (target: Publication) => void;
}

export function ProjectEndpoint({ item, projects, disabled, onReturn }: Props) {
  const { t } = useI18n();
  const [result, setResult] = useState<ProjectHealth>();
  const [issue, setIssue] = useState('');
  const endpoint = item.project?.settings;
  if (!endpoint) return null;

  async function check() {
    setIssue('');
    setResult(undefined);
    try {
      setResult(
        await api.post<ProjectHealth>(daemonPath(item) + '/health', {
          revision: item.revision,
        }),
      );
    } catch (e) {
      setIssue(errorMessage(e));
    }
  }

  return (
    <div className="grid max-w-80 min-w-44 gap-1 text-xs whitespace-normal">
      <span className="font-mono break-all">
        127.0.0.1:{endpoint.port}
        {endpoint.health_path}
      </span>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <AsyncButton
          className="-ml-1.5"
          variant="ghost"
          size="xs"
          onClick={check}
          disabled={disabled || item.status !== 'running'}
        >
          <Pulse className="size-3.5" />
          {t('project.health')}
        </AsyncButton>
        <span role="status" className="break-words">
          {result && (
            <span title={formatTimestamp(result.checked_at)}>
              HTTP {result.status} · {result.duration_ms} ms
            </span>
          )}
          {issue && <span className="text-destructive">{issue}</span>}
        </span>
      </div>
      {item.websites.map((site) => {
        const previous = site.previous_id ? projects.get(site.previous_id) : undefined;
        return (
          <div className="flex flex-wrap items-center gap-x-2" key={site.id}>
            <Link
              className="w-fit break-all text-primary hover:underline"
              to={'/websites?' + new URLSearchParams({ domain: site.domain })}
            >
              {site.domain}
              {!site.enabled && ' · ' + t('common.disabled')}
            </Link>
            {previous && (
              <Button
                variant="ghost"
                size="xs"
                className="h-auto max-w-full py-1 text-xs whitespace-normal"
                disabled={disabled || previous.status !== 'running'}
                title={previous.status !== 'running' ? t('project.startPrevious') : undefined}
                onClick={() => onReturn({ item: previous, rollback: { site, current: item } })}
              >
                {t('project.restoreTo', { name: previous.name })}
              </Button>
            )}
          </div>
        );
      })}
    </div>
  );
}
