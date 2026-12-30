import { useEffect, useState } from 'react';
import { ArrowRight, Archive } from '@phosphor-icons/react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useI18n } from '@/hooks/use-i18n';
import type { AgentTarget } from '@/lib/agent-target';
import { dockerDetail } from '@/lib/docker/api';
import { errorMessage } from '@/lib/api';

export function ComposeArchives({
  node,
  select,
  close,
}: {
  node?: AgentTarget;
  select: (name: string) => void;
  close: () => void;
}) {
  const { t } = useI18n();
  const [names, setNames] = useState<string[]>();
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void dockerDetail<{ names: string[] }>('compose_archives', 'projects', node, signal)
      .then((result) => {
        if (!signal.aborted) setNames(result.names);
      })
      .catch((e: unknown) => {
        if (!signal.aborted) setError(errorMessage(e));
      });
    return () => controller.abort();
  }, [node]);
  const matches = names?.filter((name) => name.includes(query.trim().toLowerCase()));
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {node && node.name + ' · '}
            {t('containers.archivedProjects')}
          </DialogTitle>
          <p className="text-sm leading-relaxed text-muted-foreground">
            {t('containers.archiveGuide')}
          </p>
        </DialogHeader>
        {!!names?.length && (
          <Input
            type="search"
            className="mb-3"
            value={query}
            placeholder={t('containers.project')}
            onChange={(e) => setQuery(e.target.value)}
          />
        )}
        <div className="max-h-[48vh] divide-y overflow-auto rounded-md border" aria-live="polite">
          {matches?.map((name) => (
            <button
              key={name}
              type="button"
              className="flex w-full items-center gap-3 px-3 py-3 text-left text-sm hover:bg-accent focus-visible:bg-accent"
              onClick={() => select(name)}
            >
              <Archive className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate font-medium" title={name}>
                {name}
              </span>
              <ArrowRight className="size-4 shrink-0" />
            </button>
          ))}
          {!matches?.length && (
            <p className="p-5 text-center text-sm text-muted-foreground">
              {error || t(names ? 'common.empty' : 'common.loading')}
            </p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
