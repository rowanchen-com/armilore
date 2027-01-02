import { ArrowSquareOut } from '@phosphor-icons/react';
import { Popover } from 'radix-ui';
import { toast } from 'sonner';
import { CopyButton } from '@/components/common/copy-button';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useI18n } from '@/hooks/use-i18n';
import { instanceAccessUrl, instancePorts, isWebEngine } from '@/lib/apps/instances';
import type { InstalledAppInstance } from '@/lib/apps/types';
import { copyText } from '@/lib/clipboard';
import { formatAddress } from '@/lib/format';

function accessLinks(instance: InstalledAppInstance, host: string, ports: number[]) {
  const links = new Set<string>();
  const engine = isWebEngine(instance);
  const explicit = instanceAccessUrl(instance, engine ? undefined : host);
  if (explicit && URL.canParse(explicit)) {
    const url = new URL(explicit);
    if (url.protocol === 'https:' || url.protocol === 'http:') links.add(url.href);
  }
  if (engine) {
    for (const port of ports) {
      const secure =
        instance.https_port != null
          ? port === instance.https_port
          : port !== Number(instance.port) && (port === 443 || port === 8443);
      const scheme = secure ? 'https' : 'http';
      const link = scheme + '://' + formatAddress(host, port);
      if (URL.canParse(link)) links.add(new URL(link).href);
    }
  }
  return [...links];
}

export function InstanceEndpoints({
  instance,
  host,
}: {
  instance: InstalledAppInstance;
  host: string;
}) {
  const { t } = useI18n();
  const ports = instancePorts(instance);
  const links = accessLinks(instance, host, ports);
  async function copy(value: string) {
    if (await copyText(value)) toast.success(t('common.copied'));
    else toast.error(t('common.copyManual'));
  }
  const chips = ports.map((port) => ({
    label: t('apps.port') + ' ' + port,
    value: formatAddress(host, port),
  }));
  if (!chips.length && instance.fastcgi_socket) {
    chips.push({ label: t('apps.socket'), value: instance.fastcgi_socket });
  }
  return (
    <>
      {chips.map(({ label, value }) => (
        <Tooltip key={value}>
          <TooltipTrigger asChild>
            <Button
              variant="outline"
              size="xs"
              className="font-normal tabular-nums"
              aria-label={t('common.copy') + ' ' + value}
              onClick={() => void copy(value)}
            >
              {label}
            </Button>
          </TooltipTrigger>
          <TooltipContent className="max-w-80 break-all">{value}</TooltipContent>
        </Tooltip>
      ))}
      {links.length > 0 && (
        <Popover.Root>
          <Popover.Trigger asChild>
            <Button variant="ghost" size="xs">
              {t('apps.openWebUI')} <ArrowSquareOut />
            </Button>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content
              align="start"
              sideOffset={6}
              collisionPadding={8}
              className="z-50 max-h-72 max-w-[min(26rem,calc(100vw-1rem))] overflow-auto rounded-lg border bg-popover p-2 text-sm text-popover-foreground shadow-lg"
            >
              {links.map((link) => (
                <div key={link} className="flex items-center justify-between gap-2 p-1">
                  <a
                    className="flex min-w-0 items-center gap-1.5 break-all hover:underline"
                    href={link}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {link}
                    <ArrowSquareOut className="size-4 shrink-0" />
                  </a>
                  <CopyButton size="icon-xs" variant="ghost" text={link} />
                </div>
              ))}
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      )}
    </>
  );
}
