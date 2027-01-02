import { useRef } from 'react';
import { toast } from 'sonner';
import { useConfirm } from '@/hooks/use-confirm';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import { AsyncButton } from '@/components/common/async-button';
import { NativeInput } from '@/components/ui/native-input';
import { Button } from '@/components/ui/button';
import type { FirewallData } from './use-firewall';
import { useFirewallTab, type FirewallTabProps } from './use-firewall-tab';
interface Exposure {
  protocol: string;
  port: number;
  ipv6: boolean;
  names: string[];
  available: boolean;
  blocked: boolean;
}
export function DockerRules({ disabled, revision, change }: FirewallTabProps) {
  const { t } = useI18n();
  const { data, loadError, loading } = useFirewallTab<Exposure[]>('/firewall/docker', revision);
  return (
    <section className="rounded-xl border p-card text-sm">
      <p className="pb-3 text-muted-foreground">{t('fw.dockerHint')}</p>
      {!data?.length && (loadError || t(loading ? 'common.loading' : 'common.empty'))}
      {data?.map(({ port, protocol, ipv6, names, available, blocked }) => {
        const address = (ipv6 ? 'IPv6' : 'IPv4') + ' · ' + port + '/' + protocol;
        return (
          <div key={address} className="flex flex-wrap items-center gap-3 border-t py-3">
            <strong>{address}</strong>
            <span className="mr-auto break-all">{names.join(', ')}</span>
            {!available ? (
              t('fw.unsupported')
            ) : (
              <AsyncButton
                size="sm"
                variant={blocked ? 'outline' : 'destructive'}
                disabled={disabled}
                confirm={{ title: address, description: t('fw.dockerHint'), destructive: !blocked }}
                onClick={() =>
                  change(async () => {
                    await api.post('/firewall/docker', { port, protocol, ipv6, block: !blocked });
                  })
                }
              >
                {t(blocked ? 'fw.allow' : 'fw.deny')}
              </AsyncButton>
            )}
          </div>
        );
      })}
    </section>
  );
}

export function TransferRules({
  data,
  disabled,
  change,
}: {
  data: FirewallData;
  disabled: boolean;
  change: FirewallTabProps['change'];
}) {
  const { t } = useI18n();
  const confirm = useConfirm();
  const input = useRef<HTMLInputElement>(null);
  async function restore(file: File) {
    try {
      if (file.size > 262144) throw new Error(t('fw.portLabel'));
      const list: unknown = JSON.parse(await file.text());
      if (!Array.isArray(list) || !list.length || list.length > 100)
        throw new Error(t('fw.portLabel') + ' · 1–100');
      const rows = list.map(({ port, protocol, action, source, comment }) => ({
        port,
        protocol,
        action,
        source,
        comment,
      }));
      if (
        !(await confirm({
          title: t('dk.tpl.import') + ' · ' + rows.length,
          description: rows
            .map((r) => [r.action, r.source, r.protocol, r.port].join(' '))
            .join('\n'),
          destructive: true,
        }))
      )
        return;
      await change(async () => {
        const errors = [];
        for (const [i, row] of rows.entries()) {
          try {
            await api.post('/firewall/rules', row);
          } catch (e) {
            errors.push('#' + (i + 1) + ' ' + errorMessage(e));
          }
        }
        if (errors.length) throw new Error(errors.join('\n'));
        toast.success(t('common.actionCompleted'));
      });
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }
  return (
    <div className="flex gap-2">
      <NativeInput
        hidden
        ref={input}
        type="file"
        accept=".json"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) void restore(file);
        }}
      />
      <Button
        variant="outline"
        size="sm"
        disabled={disabled}
        onClick={() => input.current?.click()}
      >
        {t('dk.tpl.import')} JSON
      </Button>
      <Button
        variant="outline"
        size="sm"
        disabled={!data.managed_rules.length}
        onClick={() => {
          const rows = data.managed_rules.map(({ port, protocol, action, source, comment }) => ({
            port,
            protocol,
            action,
            source,
            comment,
          }));
          const url = URL.createObjectURL(
            new Blob([JSON.stringify(rows, null, 2)], { type: 'application/json' }),
          );
          const a = document.createElement('a');
          a.href = url;
          a.download = 'firewall.json';
          a.click();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
        }}
      >
        {t('dk.tpl.export')} JSON
      </Button>
    </div>
  );
}
