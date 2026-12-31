import { useId, useState } from 'react';
import { ArrowSquareOut, ArrowsClockwise, CaretDown, Check } from '@phosphor-icons/react';
import { Popover } from 'radix-ui';
import { Link } from 'react-router';
import { FormField } from '@/components/common/form-section';
import { Button } from '@/components/ui/button';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useAuth } from '@/hooks/use-auth';
import { useI18n } from '@/hooks/use-i18n';
import { localPort, type ProxyTarget } from './proxy-targets';
import type { Website } from './types';
import { useProxyTargets } from './use-proxy-targets';

export function SiteProxyField({
  value,
  onChange,
  fromContainer,
  editing,
  invalid,
}: {
  value: string;
  onChange: (value: string) => void;
  fromContainer: boolean;
  editing?: Website;
  invalid: boolean;
}) {
  const { t } = useI18n();
  const { isAdmin } = useAuth();
  const id = useId();
  const { sources, groups, loading, refreshing, refresh } = useProxyTargets();
  const [choice, setChoice] = useState<string>();
  const [open, setOpen] = useState(false);
  const scheme = value.startsWith('https://') ? 'https://' : 'http://';
  const address = value.replace(/^https?:\/\//, '');
  const labels = {
    containers: t('nav.containers'),
    apps: t('dash.installedApps'),
    projects: t('runtime.projectHosting'),
  };
  const targets = sources.flatMap((source) => groups[source]?.targets ?? []);
  const bound = editing?.spec?.project;
  const port = localPort(value);
  const matches = targets.filter((item) => {
    if (item.port !== port) return false;
    if (choice !== undefined) return choice === item.key;
    if (bound) return item.projectId === bound.id;
    return !fromContainer || item.source === 'containers';
  });
  // Infer a shortcut only when the address identifies a single local service.
  const selected =
    (!loading || choice !== undefined) && matches.length === 1 ? matches[0] : undefined;
  const attached = bound && value.trim() === editing?.spec?.proxy_pass;
  const link =
    selected?.link ??
    (attached ? '/system?tab=projects&project=' + encodeURIComponent(bound.id) : '/containers');
  const linkLabel = labels[selected?.source ?? (attached ? 'projects' : 'containers')];
  const notices = sources.flatMap((source) => {
    const group = groups[source];
    if (!group) return [];
    if (group.error) return [t(group.error, { source: labels[source] })];
    return source === 'containers' && !group.targets.length ? [t('web.proxyNoPorts')] : [];
  });
  function choose(target?: ProxyTarget) {
    setChoice(target?.key ?? 'manual');
    if (target) onChange(`${target.scheme}://127.0.0.1:${target.port}`);
    setOpen(false);
  }

  return (
    <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
      <FormField
        label={t('web.upstream')}
        htmlFor={id}
        required
        error={invalid ? t('web.invalidUpstream') : undefined}
        errorId={id + '-error'}
      >
        <div className="flex min-w-0">
          <NativeSelect
            aria-label={t('common.protocol')}
            value={scheme}
            wrapperClassName="w-28 shrink-0 focus-within:z-10"
            className="rounded-r-none bg-muted pl-2.5 font-mono"
            onChange={(event) => onChange(event.target.value + address)}
          >
            <NativeSelectOption value="http://">http://</NativeSelectOption>
            <NativeSelectOption value="https://">https://</NativeSelectOption>
          </NativeSelect>
          <Input
            id={id}
            className="-ml-px min-w-0 flex-1 rounded-l-none font-mono focus-visible:z-10"
            value={address}
            required
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            placeholder="127.0.0.1:3000"
            onChange={(event) => {
              const raw = event.target.value.trimStart();
              const next = /^https?:\/\//i.test(raw)
                ? raw.replace(/^https?/i, (part) => part.toLowerCase())
                : scheme + raw;
              setChoice(selected && localPort(next) === selected.port ? selected.key : 'manual');
              onChange(next);
            }}
            aria-invalid={invalid}
            aria-describedby={invalid ? id + '-error' : undefined}
          />
        </div>
        {(attached || selected?.projectId || (!bound && editing?.site_type === 'proxy')) && (
          <p className="text-xs text-muted-foreground">
            {attached
              ? t('web.proxyBound', { name: bound.name })
              : selected?.projectId
                ? t('web.proxyProjectHint')
                : t('web.proxyPlain')}
          </p>
        )}
      </FormField>
      <FormField
        label={t('web.proxySource')}
        htmlFor={id + '-source'}
        extra={
          (isAdmin || selected?.source === 'apps') && (
            <Link
              to={link}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-xs text-(--link) hover:underline"
            >
              {linkLabel} <ArrowSquareOut className="size-3.5" />
            </Link>
          )
        }
      >
        <div className="flex min-w-0 items-center gap-2">
          <Popover.Root open={open} onOpenChange={setOpen}>
            <Popover.Trigger asChild>
              <Button
                type="button"
                variant="outline"
                id={id + '-source'}
                className="min-w-0 flex-1 justify-between border-input bg-card px-3 font-normal shadow-none"
              >
                <span className="truncate">
                  {selected
                    ? `${labels[selected.source]} · ${selected.name} · ${selected.port}`
                    : t('web.manualUpstream')}
                </span>
                <CaretDown className="size-3.5 text-muted-foreground" />
              </Button>
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content
                align="start"
                sideOffset={5}
                collisionPadding={12}
                aria-label={t('web.proxySource')}
                className="z-50 w-(--radix-popover-trigger-width) overflow-hidden rounded-lg border bg-popover shadow-lg"
              >
                <Command
                  label={t('web.proxySource')}
                  className="max-h-(--radix-popover-content-available-height)"
                >
                  <CommandInput placeholder={t('web.searchProxyTarget')} />
                  <CommandList className="max-h-72">
                    <CommandEmpty>
                      {t(loading ? 'common.loading' : 'common.noResults')}
                    </CommandEmpty>
                    <CommandItem
                      value="manual"
                      keywords={[t('web.manualUpstream')]}
                      onSelect={() => choose()}
                    >
                      {t('web.manualUpstream')}
                      {!selected && <Check className="ml-auto" />}
                    </CommandItem>
                    {sources.map((source) => {
                      const options = groups[source]?.targets;
                      return options?.length ? (
                        <CommandGroup key={source} heading={labels[source]}>
                          {options.map((item) => (
                            <CommandItem
                              key={item.key}
                              value={item.key}
                              keywords={[
                                labels[source],
                                item.name,
                                String(item.port),
                                item.mapsTo || '',
                                item.scheme,
                              ]}
                              onSelect={() => choose(item)}
                            >
                              <span className="min-w-0 flex-1 truncate">{item.name}</span>
                              <span className="font-mono text-xs text-muted-foreground">
                                {item.port}
                                {item.mapsTo && ' → ' + item.mapsTo}
                              </span>
                              {selected?.key === item.key && <Check />}
                            </CommandItem>
                          ))}
                        </CommandGroup>
                      ) : null;
                    })}
                  </CommandList>
                </Command>
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
          <Button
            type="button"
            variant="outline"
            size="icon"
            disabled={refreshing}
            aria-label={t('common.refresh')}
            title={t('common.refresh')}
            onClick={refresh}
          >
            <ArrowsClockwise className={refreshing ? 'motion-safe:animate-spin' : undefined} />
          </Button>
        </div>
        {notices.length > 0 && (
          <p role="status" className="text-xs text-muted-foreground">
            {notices.join(' · ')}
          </p>
        )}
      </FormField>
    </div>
  );
}
