import { ArrowSquareOut, Star } from '@phosphor-icons/react';
import { useState } from 'react';
import { Dialog as DialogPrimitive } from 'radix-ui';
import { toast } from 'sonner';
import { api, errorMessage } from '@/lib/api';
import { CopyButton } from '@/components/common/copy-button';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/hooks/use-i18n';
import type { siteEndpoints } from './site-bindings';
import type { Website } from './types';

type Props = { site: Website; endpoint: ReturnType<typeof siteEndpoints> };

export function SiteFavorite({ site, reload }: { site: Website; reload: () => Promise<void> }) {
  const { t } = useI18n();
  const [pending, setPending] = useState(false);
  const label = t(site.favorite ? 'web.unfavorite' : 'web.favorite');
  async function toggle() {
    setPending(true);
    try {
      await api.put('/websites/' + site.id + '/favorite', { enabled: !site.favorite });
      await reload();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setPending(false);
    }
  }
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-xs"
      disabled={pending}
      title={label}
      aria-label={label + ' · ' + site.primary_domain}
      aria-pressed={!!site.favorite}
      onClick={() => void toggle()}
    >
      <Star
        weight={site.favorite ? 'fill' : 'regular'}
        className={site.favorite ? 'text-amber-600 dark:text-amber-400' : 'text-muted-foreground'}
      />
    </Button>
  );
}

export function SiteAddresses({ site, endpoint }: Props) {
  const { t } = useI18n();
  const [selected, setSelected] = useState<number>();
  const port = endpoint.targets.find((t) => t.port === selected)?.port ?? endpoint.preferred;
  const names = [
    site.primary_domain,
    ...(site.spec?.aliases ?? []),
    ...(site.spec?.bindings ?? []).map((binding) => binding.domain),
  ].filter((name, index, all) => all.indexOf(name) === index);
  const label = t('web.siteAddresses');
  return (
    <Dialog>
      <DialogPrimitive.Trigger asChild>
        <Button
          type="button"
          variant="link"
          size="icon-xs"
          className="shrink-0 text-muted-foreground hover:text-primary"
          aria-label={label + ' · ' + site.primary_domain}
          title={label + ' · ' + endpoint.ports}
        >
          <ArrowSquareOut className="size-3.5" />
        </Button>
      </DialogPrimitive.Trigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{label}</DialogTitle>
          <DialogDescription className="wrap-anywhere">{site.primary_domain}</DialogDescription>
        </DialogHeader>
        {endpoint.targets.length > 1 && (
          <NativeSelect
            aria-label={t('apps.port')}
            value={port}
            onChange={(e) => setSelected(Number(e.currentTarget.value))}
          >
            {endpoint.targets.map(({ port, label }) => (
              <NativeSelectOption key={port} value={port}>
                {label}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        )}
        <ul className="mt-2 max-h-[55dvh] divide-y overflow-y-auto overscroll-contain">
          {names.map((name) => {
            const { url } = endpoint.address(name, port);
            return (
              <li
                key={name}
                className="flex items-center justify-between gap-2 py-2 text-sm wrap-anywhere"
              >
                {name.includes('*') ? (
                  <span>{url}</span>
                ) : (
                  <a
                    className="inline-flex min-w-0 items-center gap-1 text-primary hover:underline focus-visible:underline"
                    href={url}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <span className="min-w-0">{url}</span>
                    <ArrowSquareOut className="size-3.5 shrink-0" />
                  </a>
                )}
                <CopyButton
                  key={url}
                  text={url}
                  variant="ghost"
                  size="icon-sm"
                  label={t('common.copy') + ' · ' + url}
                />
              </li>
            );
          })}
        </ul>
      </DialogContent>
    </Dialog>
  );
}
