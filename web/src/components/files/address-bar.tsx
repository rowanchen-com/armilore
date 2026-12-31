import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowUp, ArrowLeft, ArrowRight, ArrowsClockwise, CaretRight } from '@phosphor-icons/react';
import { CopyButton } from '@/components/common/copy-button';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useI18n } from '@/hooks/use-i18n';

function buildBreadcrumbs(fullPath: string): { label: string; path: string }[] {
  if (!fullPath) return [];
  const parts = fullPath.split('/').filter(Boolean);
  const crumbs: { label: string; path: string }[] = [{ label: '/', path: '/' }];
  parts.forEach((seg, idx) => {
    crumbs.push({ label: seg, path: '/' + parts.slice(0, idx + 1).join('/') });
  });
  return crumbs;
}

export function AddressBar({
  directory,
  parent,
  load,
  addressButton,
  openTab,
  back,
  forward,
  refresh,
  loading,
}: {
  addressButton?: React.Ref<HTMLButtonElement>;
  directory: string;
  parent: string;
  back?: () => void;
  forward?: () => void;
  refresh: () => void;
  loading: boolean;
  load: (path: string) => void;
  openTab?: (path: string) => void;
}) {
  const { t } = useI18n();
  const [addressMode, setAddressMode] = useState(false);
  const [path, setPath] = useState('');
  const breadcrumbs = useMemo(() => buildBreadcrumbs(directory), [directory]);
  const trail = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (trail.current) trail.current.scrollLeft = trail.current.scrollWidth;
  }, [directory, addressMode]);
  return (
    <div className="flex min-w-0 flex-1 items-center gap-1">
      <Button
        variant="ghost"
        size="icon-sm"
        disabled={!back || loading}
        aria-label={t('fs.back')}
        title={t('fs.back') + ' (Alt+←)'}
        onClick={back}
      >
        <ArrowLeft />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        disabled={!forward || loading}
        aria-label={t('fs.forward')}
        title={t('fs.forward') + ' (Alt+→)'}
        onClick={forward}
      >
        <ArrowRight />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={t('fs.up')}
        title={t('fs.up') + ' (Alt+↑)'}
        disabled={!parent || loading}
        onClick={() => parent && void load(parent)}
      >
        <ArrowUp weight="regular" />
      </Button>
      {addressMode ? (
        <Input
          aria-label={t('fs.address')}
          autoFocus
          value={path}
          onFocus={(e) => e.currentTarget.select()}
          onBlur={() => setAddressMode(false)}
          onChange={(e) => setPath(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setAddressMode(false);
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              setAddressMode(false);
              void load(path);
            }
          }}
          className="min-w-0 flex-1 font-mono text-xs"
        />
      ) : (
        <div className="flex h-control min-w-0 flex-1 items-center overflow-hidden rounded-[7px] border border-input bg-card px-1 text-xs transition-[border-color] hover:border-border-strong">
          <div
            className="flex max-w-[calc(100%-24px)] items-center overflow-x-auto font-mono [scrollbar-width:none]"
            ref={trail}
          >
            {breadcrumbs.map((crumb, idx) => (
              <span key={crumb.path} className="flex shrink-0 items-center">
                {!!idx && <CaretRight className="size-3 text-muted-foreground" />}
                <button
                  className="cursor-pointer rounded px-2 py-1 whitespace-nowrap hover:bg-muted"
                  title={crumb.path}
                  onAuxClick={(event) => {
                    if (event.button === 1 && openTab && !loading) {
                      event.preventDefault();
                      openTab(crumb.path);
                    }
                  }}
                  onClick={() => {
                    if (idx === breadcrumbs.length - 1) {
                      setPath(directory);
                      setAddressMode(true);
                    } else void load(crumb.path);
                  }}
                >
                  {crumb.label}
                </button>
              </span>
            ))}
          </div>
          <button
            ref={addressButton}
            aria-label={t('fs.address')}
            title={t('fs.address') + ' (F4)'}
            className="h-full min-w-6 flex-1 cursor-text"
            onClick={() => {
              setPath(directory);
              setAddressMode(true);
            }}
          />
        </div>
      )}
      <CopyButton text={directory} variant="ghost" />
      <Button
        variant="ghost"
        size="icon-sm"
        disabled={loading}
        title={t('common.refresh')}
        aria-label={t('common.refresh')}
        onClick={refresh}
      >
        <ArrowsClockwise className={loading ? 'motion-safe:animate-spin' : ''} />
      </Button>
    </div>
  );
}
