import { LockSimple } from '@phosphor-icons/react';
import { Badge } from '@/components/ui/badge';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useI18n } from '@/hooks/use-i18n';
import type { ExtensionOrigin } from '@/lib/apps/types';

const origins = {
  builtin: {
    label: 'apps.extensions.builtin',
    hint: 'apps.extensions.builtinHint',
    variant: 'secondary',
  },
  core: { label: 'apps.extensions.core', hint: 'apps.extensions.coreHint', variant: 'info' },
  official: {
    label: 'apps.extensions.official',
    hint: 'apps.extensions.officialHint',
    variant: 'success',
  },
  third_party: {
    label: 'apps.extensions.thirdPartyPrebuilt',
    hint: 'apps.extensions.thirdPartyHint',
    variant: 'outline',
  },
  pie: { label: 'apps.extensions.pie', hint: 'apps.extensions.pieHint', variant: 'warning' },
} as const;

export function ExtensionBadge({ origin, name }: { origin: ExtensionOrigin; name?: string }) {
  const { t } = useI18n();
  const { label, hint, variant } = origins[origin];
  const badge = (
    <Badge
      variant={variant}
      className="max-w-full whitespace-normal wrap-anywhere"
      title={name ? t(label) : undefined}
      tabIndex={name ? undefined : 0}
    >
      {name ? <code>{name}</code> : t(label)}
    </Badge>
  );
  if (name) return badge;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{badge}</TooltipTrigger>
      <TooltipContent className="max-w-72">{t(hint)}</TooltipContent>
    </Tooltip>
  );
}

export function RequiredExtensions({ core }: { core: string[] }) {
  const { t } = useI18n();
  return (
    <section className="space-y-2">
      <h3 className="flex items-center gap-1.5 text-sm font-medium">
        <LockSimple className="size-4" aria-hidden="true" />
        {t('apps.extensions.required')}
      </h3>
      <p className="text-xs leading-relaxed text-muted-foreground">
        {t('apps.extensions.requiredHint', {
          count: core.length,
          examples: 'curl / openssl / fileinfo / sodium / pdo_sqlite / dom / xml',
        })}
      </p>
      <div className="flex flex-wrap gap-1.5">
        {core.map((name) => (
          <ExtensionBadge key={name} origin="core" name={name} />
        ))}
      </div>
    </section>
  );
}
