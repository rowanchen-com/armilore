import { useId } from 'react';
import { ArrowsClockwise } from '@phosphor-icons/react';
import { AsyncButton } from '@/components/common/async-button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { useI18n } from '@/hooks/use-i18n';
import { cacheError, cacheFields, pageCache, publicPaths } from './page-cache';
import type { PageCache } from './types';

interface Props {
  domain: string;
  value: PageCache;
  paused: boolean;
  manual: boolean;
  dirty: boolean;
  canRefresh: boolean;
  onChange: (next: PageCache) => void;
  onRefresh: () => Promise<void>;
}

export function SitePageCache({
  domain,
  value,
  paused,
  manual,
  dirty,
  canRefresh,
  onChange,
  onRefresh,
}: Props) {
  const { t } = useI18n();
  const id = useId();
  const error = cacheError(value);
  return (
    <section className="grid min-w-0 gap-4 rounded-md border p-4">
      <div className="flex items-start justify-between gap-4">
        <div className="space-y-1">
          <Label htmlFor={id}>{t('pageCache.title')}</Label>
          <p className="text-xs leading-relaxed text-muted-foreground">{t('pageCache.hint')}</p>
        </div>
        <Switch
          id={id}
          checked={value.enabled}
          onCheckedChange={(enabled) =>
            onChange(!enabled && error ? pageCache() : { ...value, enabled })
          }
        />
      </div>
      {value.enabled && (
        <div className="grid min-w-0 gap-4 motion-safe:animate-in motion-safe:fade-in">
          {(paused || manual) && (
            <Alert variant="info">
              <AlertDescription>
                {t(manual ? 'pageCache.manual' : 'pageCache.paused')}
              </AlertDescription>
            </Alert>
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            {cacheFields.map(({ key, label, min, max }) => {
              const valid = Number.isInteger(value[key]) && value[key] >= min && value[key] <= max;
              return (
                <label key={key} className="grid min-w-0 gap-1.5 text-xs">
                  <span className="flex flex-wrap justify-between gap-x-2">
                    {t(label)}
                    <span className={valid ? 'text-muted-foreground' : 'text-destructive'}>
                      {min} – {max}
                    </span>
                  </span>
                  <Input
                    type="number"
                    min={min}
                    max={max}
                    step={1}
                    value={value[key] || ''}
                    aria-invalid={!valid}
                    onChange={(event) => onChange({ ...value, [key]: Number(event.target.value) })}
                  />
                </label>
              );
            })}
          </div>
          <label className="grid min-w-0 gap-1.5 text-xs">
            <span className="flex flex-wrap justify-between gap-x-2">
              {t('pageCache.paths')}
              <span className="tabular-nums text-muted-foreground">
                {publicPaths(value).length} / 32
              </span>
            </span>
            <Textarea
              rows={4}
              className="max-h-44 resize-y font-mono"
              value={value.paths.join('\n')}
              aria-invalid={error === 'pageCache.invalid'}
              placeholder={'/\n/news/\n/about.php'}
              onChange={(event) => onChange({ ...value, paths: event.target.value.split('\n') })}
            />
          </label>
          {error && (
            <p role="alert" className="text-xs text-destructive">
              {t(error)}
            </p>
          )}
          <p className="text-xs leading-relaxed text-muted-foreground">{t('pageCache.rules')}</p>
          <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-3">
            <p className="min-w-0 flex-1 basis-64 text-xs leading-relaxed text-muted-foreground">
              {t(dirty ? 'pageCache.saveFirst' : 'pageCache.header')}
            </p>
            <AsyncButton
              size="sm"
              variant="outline"
              disabled={!canRefresh || dirty}
              confirm={{
                title: t('pageCache.confirm', { domain }),
                description: t('pageCache.scope'),
              }}
              onClick={onRefresh}
            >
              <ArrowsClockwise className="size-4" />
              {t('pageCache.refresh')}
            </AsyncButton>
          </div>
        </div>
      )}
    </section>
  );
}
