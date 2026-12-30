import { Folder, Plus, X } from '@phosphor-icons/react';
import { useLayoutEffect, useRef } from 'react';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/hooks/use-i18n';
import { cn } from '@/lib/utils';
import type { useFileBrowser } from './use-file-browser';

type Tabs = ReturnType<typeof useFileBrowser>['tabs'];

export function AddDirectoryTab({ tabs, disabled }: { tabs: Tabs; disabled: boolean }) {
  const { t } = useI18n();
  return (
    <Button
      type="button"
      size="icon-sm"
      variant="ghost"
      disabled={disabled}
      aria-label={t('fs.newTab')}
      title={t('fs.newTab')}
      onClick={() => void tabs.open()}
    >
      <Plus />
    </Button>
  );
}

export function DirectoryTabBar({ tabs, disabled }: { tabs: Tabs; disabled: boolean }) {
  const { t } = useI18n();
  const active = useRef<HTMLButtonElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const names = tabs.items.map(({ path }) => path.split(/[\\/]/).filter(Boolean));
  const unique = new Set<string>();
  const duplicates = new Set<string>();
  for (const parts of names) {
    const last = parts.at(-1);
    if (!last) continue;
    if (unique.has(last)) duplicates.add(last);
    unique.add(last);
  }
  useLayoutEffect(() => {
    const scroller = strip.current;
    const item = active.current?.parentElement;
    if (!scroller || !item) return;
    const { left, right } = item.getBoundingClientRect();
    const bounds = scroller.getBoundingClientRect();
    if (left < bounds.left) scroller.scrollLeft += left - bounds.left;
    else if (right > bounds.right) scroller.scrollLeft += right - bounds.right;
  }, [tabs.active, tabs.items.length]);
  return (
    <div className="sticky top-0 z-20 flex min-w-0 items-center gap-1 rounded-t-[inherit] border-b bg-card px-card py-2">
      <div
        ref={strip}
        className="flex min-w-0 gap-1 overflow-x-auto [scrollbar-width:thin]"
        role="group"
        aria-label={t('fs.directoryTabs')}
      >
        {tabs.items.map(({ id, path, select }, index) => {
          const current = id === tabs.active;
          const parts = names[index];
          const leaf = parts.at(-1) || path;
          const name = duplicates.has(leaf) && parts.length > 1 ? parts.slice(-2).join('/') : leaf;
          const close = t('fs.closeTab', { name: path });
          return (
            <div
              key={id}
              className={cn(
                'flex max-w-52 shrink-0 items-center rounded-md text-sm transition-colors',
                current
                  ? 'bg-accent text-accent-foreground'
                  : 'text-muted-foreground hover:bg-muted',
              )}
              onAuxClick={(event) => {
                if (!disabled && event.button === 1) {
                  event.preventDefault();
                  void tabs.close(id);
                }
              }}
              onKeyDown={(event) => {
                if (disabled || event.altKey || event.ctrlKey || event.metaKey) return;
                if (event.key === 'Delete') {
                  event.preventDefault();
                  if (!event.repeat) void tabs.close(id);
                  return;
                }
                const keys = ['Home', 'End', 'ArrowLeft', 'ArrowRight'];
                if (!keys.includes(event.key)) return;
                event.preventDefault();
                const buttons =
                  strip.current?.querySelectorAll<HTMLButtonElement>('[data-directory-tab]');
                if (!buttons?.length) return;
                const target =
                  event.key === 'Home'
                    ? 0
                    : event.key === 'End'
                      ? buttons.length - 1
                      : (index + (event.key === 'ArrowLeft' ? -1 : 1) + buttons.length) %
                        buttons.length;
                buttons[target].focus();
              }}
            >
              <button
                type="button"
                data-directory-tab
                ref={current ? active : undefined}
                disabled={disabled}
                aria-current={current ? 'page' : undefined}
                title={path}
                aria-label={path}
                className="flex min-w-0 items-center gap-1.5 rounded-md py-1.5 pr-1 pl-2.5 focus-visible:ring-2 focus-visible:ring-inset"
                onClick={select}
              >
                <Folder className="size-4 shrink-0" weight={current ? 'duotone' : 'regular'} />
                <span className="truncate">{name}</span>
              </button>
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                disabled={disabled}
                className="mr-1 shrink-0"
                aria-label={close}
                title={close}
                onClick={() => void tabs.close(id)}
              >
                <X />
              </Button>
            </div>
          );
        })}
      </div>
      <AddDirectoryTab tabs={tabs} disabled={disabled} />
    </div>
  );
}
