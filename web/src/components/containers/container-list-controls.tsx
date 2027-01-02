import { Columns } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuCheckboxItem,
} from '@/components/ui/dropdown-menu';
import {
  NativeSelect,
  NativeSelectOption,
  NativeSelectOptGroup,
} from '@/components/ui/native-select';
import { dockerState, healthFilters, type containerCounts } from '@/lib/docker/resources';
import { useI18n } from '@/hooks/use-i18n';
import { intervals, optional, type useContainerView } from './use-container-view';

export function ContainerListControls({
  view,
  stats,
  counts,
  filter,
  onFilter,
}: {
  view: ReturnType<typeof useContainerView>;
  stats: boolean;
  counts?: ReturnType<typeof containerCounts>;
  filter: string;
  onFilter: (value: string) => void;
}) {
  const { t } = useI18n();
  // Keep an active filter selectable when the last matching container changes state.
  const present = (key: string) => filter === key || counts?.byFilter.has(key);
  const states = new Set([
    'running',
    'paused',
    'stopped',
    'restarting',
    'removing',
    ...(counts?.byFilter.keys() ?? []),
    filter,
  ]);
  const health = healthFilters.filter(present);
  const option = (key: string) => (
    <NativeSelectOption value={key} key={key}>
      {dockerState(key, t)} · {counts ? (counts.byFilter.get(key) ?? 0) : '—'}
    </NativeSelectOption>
  );
  return (
    <>
      <NativeSelect
        wrapperClassName="w-fit max-w-48"
        aria-label={t('common.status')}
        value={filter}
        onChange={(e) => onFilter(e.target.value)}
      >
        <NativeSelectOption value="">
          {t('containers.all')} · {counts?.containers ?? '—'}
        </NativeSelectOption>
        <NativeSelectOption value="issues">
          {t('containers.problems')} · {counts?.issues ?? '—'}
        </NativeSelectOption>
        {[...states]
          .filter((key) => key && key !== 'issues' && !healthFilters.includes(key) && present(key))
          .map(option)}
        {health.length > 0 && (
          <NativeSelectOptGroup label={t('containers.health')}>
            {health.map(option)}
          </NativeSelectOptGroup>
        )}
      </NativeSelect>
      <NativeSelect
        wrapperClassName="w-fit max-w-48"
        value={view.seconds}
        aria-label={t('containers.autoRefresh')}
        title={t('containers.autoRefresh')}
        onChange={(event) => view.interval(Number(event.target.value))}
      >
        {intervals.map((seconds) => (
          <NativeSelectOption value={seconds} key={seconds}>
            {seconds ? t('containers.everySeconds', { seconds }) : t('containers.manualRefresh')}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            size="icon"
            variant="outline"
            title={t('containers.columns')}
            aria-label={t('containers.columns')}
          >
            <Columns className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {optional
            .filter(({ key }) => stats || key !== 'containers.stats')
            .map(({ key }) => (
              <DropdownMenuCheckboxItem
                key={key}
                checked={!view.hidden.has(key)}
                onCheckedChange={() => view.toggle(key)}
                onSelect={(event) => event.preventDefault()}
              >
                {t(key)}
              </DropdownMenuCheckboxItem>
            ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}
