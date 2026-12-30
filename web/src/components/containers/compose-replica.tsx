import { DotsThree } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
  DropdownMenuLabel,
  DropdownMenuItem,
} from '@/components/ui/dropdown-menu';
import { useI18n } from '@/hooks/use-i18n';
import type { ContainerMember } from '@/lib/docker/resources';
import type { Detail } from '@/lib/docker/api';
import { ContainerStatus } from './container-status';

export type Replica = ContainerMember & {
  image: string;
  status: string;
  ports: string;
  oneoff: boolean;
};

export function ComposeReplica({
  project,
  replica: r,
  view,
  commit,
  terminal,
  nodeName,
  actions,
  disabled,
}: {
  project: string;
  replica: Replica;
  view: (detail: Detail) => void;
  commit?: (id: string) => void;
  terminal?: (target: { target: string; name: string }) => void;
  nodeName?: string;
  actions: { label: string; run: () => void }[];
  disabled: boolean;
}) {
  const { t } = useI18n();
  const show = (kind: Detail['kind']) => view({ kind, target: r.id, name: r.name });
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5">
      <div className="min-w-0 basis-full md:flex-1">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => show('inspect')}
            className="truncate text-left font-medium hover:underline"
            title={r.id}
          >
            {r.name}
          </button>
          {r.oneoff && (
            <span className="shrink-0 text-xs text-muted-foreground">{t('containers.oneOff')}</span>
          )}
          <ContainerStatus row={{ State: r.state, Status: r.status }} t={t} />
        </div>
        <p className="mt-1 truncate font-mono text-xs text-muted-foreground" title={r.image}>
          {r.image}
        </p>
        {r.ports && (
          <p className="mt-0.5 truncate font-mono text-xs text-muted-foreground" title={r.ports}>
            {r.ports}
          </p>
        )}
      </div>
      <div className="flex flex-wrap gap-1">
        <Button
          size="xs"
          variant="outline"
          onClick={() =>
            view({ kind: 'compose_logs', target: project, member: r.id, name: project })
          }
        >
          {t('containers.logs')}
        </Button>
        <Button size="xs" variant="ghost" onClick={() => show('inspect')}>
          {t('containers.inspect')}
        </Button>
        {r.state === 'running' && (
          <>
            <Button size="xs" variant="ghost" onClick={() => show('stats')}>
              {t('containers.stats')}
            </Button>
            {terminal && !r.oneoff && (
              <Button
                size="xs"
                variant="ghost"
                disabled={disabled}
                onClick={() =>
                  terminal({
                    target: r.id,
                    name: [nodeName, r.name].filter(Boolean).join(' · '),
                  })
                }
              >
                {t('dk.execTerminal')}
              </Button>
            )}
          </>
        )}
        {commit && !r.oneoff && ['created', 'paused', 'running', 'exited'].includes(r.state) && (
          <Button size="xs" variant="ghost" disabled={disabled} onClick={() => commit(r.id)}>
            {t('containers.commit')}
          </Button>
        )}
        {actions.length > 0 && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                size="icon-sm"
                variant="ghost"
                disabled={disabled}
                aria-label={t('common.menu') + ' · ' + r.name}
              >
                <DotsThree />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuLabel className="max-w-60 truncate" title={r.name}>
                {r.name}
              </DropdownMenuLabel>
              {actions.map((action) => (
                <DropdownMenuItem key={action.label} onSelect={action.run}>
                  {action.label}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
    </div>
  );
}
