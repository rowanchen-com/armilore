import { useState } from 'react';
import { api } from '@/lib/api';
import { useI18n } from '@/hooks/use-i18n';
import { HostConfigEditor } from '@/components/common/host-config-editor';
import { AsyncButton } from '@/components/common/async-button';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';

const cleanup = [
  ['packages', 'sysx.packages'],
  ['journal', 'sysx.expiredLogs'],
  ['temp', 'jobs.tmpfiles'],
  ['docker', 'sysx.dockerCache'],
] as const;
export function HostTools() {
  const { t } = useI18n();
  const [action, setAction] = useState('ping');
  const [address, setAddress] = useState('');
  const [port, setPort] = useState('443');
  const [result, setResult] = useState<Record<string, string>>({});
  async function run(key: string, action: string, target: string) {
    const output = await api.post<string>('/toolbox/utilities', {
      action,
      target,
      port: action === 'tcp' ? Number(port) : undefined,
      confirm: action === 'clean' ? target : undefined,
    });
    setResult((previous) => ({ ...previous, [key]: output || t('common.actionCompleted') }));
  }
  const report = (key: string) =>
    result[key] && (
      <pre className="my-2 max-h-64 overflow-auto rounded-md bg-muted/40 p-3 text-xs break-all whitespace-pre-wrap">
        {result[key]}
      </pre>
    );
  return (
    <>
      <section className="space-y-3 rounded-xl border p-card text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <strong className="mr-auto">{t('sysx.diag')}</strong>
          <HostConfigEditor kind="hosts" />
          <HostConfigEditor kind="dns" />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <NativeSelect
            wrapperClassName="w-28"
            value={action}
            aria-label={t('common.protocol')}
            onChange={(e) => setAction(e.target.value)}
          >
            {['ping', 'tcp', 'dns'].map((v) => (
              <NativeSelectOption value={v} key={v}>
                {v.toUpperCase()}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          <Input
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            aria-label={t('sysx.hostname')}
            placeholder="example.com"
            className="max-w-sm"
          />
          {action === 'tcp' && (
            <Input
              type="number"
              value={port}
              min={1}
              max={65535}
              className="w-28"
              aria-label={t('apps.port')}
              onChange={(e) => setPort(e.target.value)}
            />
          )}
          <AsyncButton
            disabled={!address.trim()}
            onClick={() => run('probe', action, address.trim())}
          >
            {t('jobs.run')}
          </AsyncButton>
        </div>
        {report('probe')}
      </section>
      <section className="divide-y rounded-xl border px-card text-sm">
        {cleanup.map(([scope, label]) => (
          <div key={scope} className="py-4">
            <div className="flex flex-wrap items-center gap-2">
              <strong className="mr-auto">{t(label)}</strong>
              <AsyncButton size="sm" variant="outline" onClick={() => run(scope, 'scan', scope)}>
                {t('sysx.scan')}
              </AsyncButton>
              <AsyncButton
                size="sm"
                variant="outline"
                confirm={{ title: t('sysx.clean') + ' · ' + t(label), destructive: true }}
                onClick={() => run(scope, 'clean', scope)}
              >
                {t('sysx.clean')}
              </AsyncButton>
            </div>
            {report(scope)}
          </div>
        ))}
      </section>
    </>
  );
}
