import { useCallback, useState } from 'react';
import { AsyncButton } from '@/components/common/async-button';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/hooks/use-i18n';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { api } from '@/lib/api';
import { HostConfigEditor } from '@/components/common/host-config-editor';
import { Link } from 'react-router';

type Session = { id: string; user: string; ip: string; tty: string; revision: string };
type View = { status: string; unit: string; sessions?: Session[] | null };
const endpoint = '/toolbox/ssh/access';
export function SshAccess({
  onPublic,
  onSaved,
}: {
  onPublic: (value: string) => void;
  onSaved: () => void;
}) {
  const { t } = useI18n();
  const [data, setData] = useState<View>();
  const [pair, setPair] = useState<{ key: string; public: string; algorithm: string }>();
  const read = useCallback(async (read: PollFetcher) => {
    setData(await read<View>(endpoint));
  }, []);
  const { refresh, loadError } = usePolling(read, { pollMs: 15000 });
  return (
    <section className="space-y-3 rounded-xl border p-card text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <strong className="mr-auto">
          {data?.unit || 'SSH'} · {loadError || data?.status || '—'}
        </strong>
        {(['start', 'restart', 'stop'] as const).map((action, i) => {
          const label = t(
            (['sysx.serviceStart', 'sysx.serviceRestart', 'sysx.serviceStop'] as const)[i],
          );
          return (
            <AsyncButton
              key={action}
              size="sm"
              variant="outline"
              disabled={!data?.unit}
              confirm={{
                title: label + ' · ' + data?.unit,
                description: t('sysx.sshRisk'),
                typeToConfirm: action === 'stop' ? data?.unit : undefined,
                destructive: action === 'stop',
              }}
              onClick={async () => {
                await api.post(endpoint, { action, confirm: data?.unit });
                refresh();
              }}
            >
              {label}
            </AsyncButton>
          );
        })}
        <HostConfigEditor kind="sshd" updated={onSaved} />
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <span>{t('sysx.keypair')}</span>
        {(['ed25519', 'rsa'] as const).map((algorithm) => (
          <AsyncButton
            key={algorithm}
            disabled={!!pair}
            size="sm"
            variant="outline"
            onClick={async () => {
              const payload = await api.post<{ key: string; public: string }>(endpoint, {
                action: algorithm,
              });
              setPair({ ...payload, algorithm });
            }}
          >
            {algorithm === 'rsa' ? 'RSA 4096' : 'Ed25519'}
          </AsyncButton>
        ))}
        {pair && (
          <Button
            size="sm"
            onClick={() => {
              const url = URL.createObjectURL(
                new Blob([pair.key], { type: 'application/octet-stream' }),
              );
              const a = document.createElement('a');
              a.href = url;
              a.download = 'id_' + pair.algorithm;
              a.click();
              setTimeout(() => URL.revokeObjectURL(url), 1000);
              onPublic(pair.public);
              setPair(undefined);
            }}
          >
            {t('sysx.keyDownload')}
          </Button>
        )}
      </div>
      <div className="flex items-center justify-between border-t pt-3">
        <strong>
          {t('sysx.connected')} · {data?.sessions?.length ?? '—'}
        </strong>
        <Link to="/logs?tab=ssh" className="text-primary underline-offset-2 hover:underline">
          {t('nav.logs')} · SSH
        </Link>
      </div>
      {data?.sessions?.map((s) => (
        <div key={s.id} className="flex flex-wrap items-center gap-2 border-t pt-2">
          <code className="mr-auto">
            #{s.id} · {s.user} · {s.ip} · {s.tty}
          </code>
          <AsyncButton
            size="sm"
            variant="outline"
            confirm={{
              title: t('sysx.disconnect') + ' · ' + s.user + ' ' + s.ip,
              destructive: true,
            }}
            onClick={async () => {
              await api.post(endpoint, {
                action: 'disconnect',
                id: s.id,
                revision: s.revision,
                confirm: s.id,
              });
              refresh();
            }}
          >
            {t('sysx.disconnect')}
          </AsyncButton>
        </div>
      ))}
    </section>
  );
}
