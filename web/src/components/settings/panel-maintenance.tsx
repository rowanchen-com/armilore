import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { AsyncButton } from '@/components/common/async-button';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { NativeInput } from '@/components/ui/native-input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Textarea } from '@/components/ui/textarea';
import { useAuth } from '@/hooks/use-auth';
import { useConfirm } from '@/hooks/use-confirm';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';

type Policy = {
  session_minutes: number;
  proxy: string;
  allow_ips: string;
  trusted_proxies: string;
  entrance_response: number;
};
const endpoint = '/panel/policy';
export function PolicyCard({ general = false }: { general?: boolean }) {
  const { t } = useI18n();
  const { session } = useAuth();
  const [base, setBase] = useState<Policy>();
  const [draft, setDraft] = useState<Policy>();
  const [failed, setFailed] = useState('');
  const [saving, setSaving] = useState(false);
  const [revision, reload] = useState(0);
  useEffect(() => {
    let active = true;
    api
      .get<Policy>(endpoint)
      .then((policy) => {
        if (active) {
          setDraft(policy);
          setBase(policy);
          setFailed('');
        }
      })
      .catch((e) => {
        if (active) setFailed(errorMessage(e));
      });
    return () => {
      active = false;
    };
  }, [revision]);
  async function save() {
    setSaving(true);
    try {
      const policy = await api.put<Policy>(endpoint, { expected: base, policy: draft });
      setBase(policy);
      setDraft(policy);
      setFailed('');
      toast.success(t('common.changesSaved'));
    } catch (e) {
      setFailed(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t(general ? 'set.connection' : 'set.ipPolicy')}</CardTitle>
      </CardHeader>
      <CardContent className="max-w-[780px] space-y-4 text-sm">
        {failed && (
          <div role="alert" className="flex items-center justify-between gap-2 text-destructive">
            {failed}
            <Button
              disabled={saving}
              size="sm"
              variant="outline"
              onClick={() => reload((v) => v + 1)}
            >
              {t('common.refresh')}
            </Button>
          </div>
        )}
        {draft ? (
          <fieldset disabled={saving} className="min-w-0 space-y-4">
            {general ? (
              <>
                <label className="grid gap-1.5">
                  {t('set.sessionMinutes')}
                  <Input
                    type="number"
                    min={5}
                    max={10080}
                    value={draft.session_minutes || ''}
                    onChange={(e) =>
                      setDraft({ ...draft, session_minutes: Number(e.target.value) })
                    }
                  />
                </label>
                <label className="grid gap-1.5">
                  {t('set.outboundProxy')}
                  <Input
                    placeholder="http://127.0.0.1:8080"
                    autoComplete="off"
                    value={draft.proxy}
                    onChange={(e) => setDraft({ ...draft, proxy: e.target.value })}
                  />
                </label>
              </>
            ) : (
              <>
                <label className="grid gap-1.5">
                  {t('set.tokenIps')}
                  <Textarea
                    rows={3}
                    value={draft.allow_ips}
                    placeholder={session?.client_ip}
                    onChange={(e) => setDraft({ ...draft, allow_ips: e.target.value })}
                  />
                </label>
                <p className="text-muted-foreground">
                  {t('set.tokenIpsHint')} · {session?.client_ip}
                </p>
                <label className="grid gap-1.5">
                  {t('set.trustedProxies')}
                  <Textarea
                    rows={3}
                    value={draft.trusted_proxies}
                    placeholder="192.0.2.1/32"
                    onChange={(e) => setDraft({ ...draft, trusted_proxies: e.target.value })}
                  />
                </label>
                <p className="text-muted-foreground">{t('set.proxyHint')}</p>
                <label className="grid gap-1.5">
                  {t('set.entranceResponse')}
                  <NativeSelect
                    value={String(draft.entrance_response)}
                    onChange={(e) =>
                      setDraft({ ...draft, entrance_response: Number(e.target.value) })
                    }
                  >
                    <NativeSelectOption value="0">404 · {t('set.entrance')}</NativeSelectOption>
                    <NativeSelectOption value="1">404 · {t('set.decoy')}</NativeSelectOption>
                    {[400, 403, 404, 444, 500].map((code) => (
                      <NativeSelectOption value={String(code)} key={code}>
                        {code}
                        {code === 444 ? ' · ∅' : ' · HTML'}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                </label>
              </>
            )}
            <div className="flex justify-end">
              <AsyncButton
                onClick={save}
                disabled={
                  !Number.isInteger(draft.session_minutes) ||
                  draft.session_minutes < 5 ||
                  draft.session_minutes > 10080 ||
                  JSON.stringify(base) === JSON.stringify(draft)
                }
              >
                {t('common.save')}
              </AsyncButton>
            </div>
          </fieldset>
        ) : (
          !failed && t('common.loading')
        )}
      </CardContent>
    </Card>
  );
}

// Validate a local release artifact without transferring or executing its contents.
function OfflineCheck() {
  const { t } = useI18n();
  const [file, setFile] = useState<File>();
  const [digest, setDigest] = useState('');
  const [checked, setChecked] = useState('');
  const [busy, setBusy] = useState(false);
  async function check() {
    if (!file) return;
    setBusy(true);
    setChecked('');
    try {
      if (file.size < 64 || file.size > 256 * 1024 * 1024 || !window.crypto.subtle)
        throw new Error(t('set.offlineHint'));
      const { arch } = await api.get<{ arch: string }>('/version');
      const bytes = await file.arrayBuffer();
      const view = new DataView(bytes);
      const target = arch === 'x86_64' ? 62 : arch === 'aarch64' ? 183 : undefined;
      if (
        view.getUint32(0) !== 0x7f454c46 ||
        view.getUint8(4) !== 2 ||
        view.getUint8(5) !== 1 ||
        ![2, 3].includes(view.getUint16(16, true)) ||
        view.getUint16(18, true) !== target
      )
        throw new Error(t('set.binaryMismatch'));
      const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (b) =>
        b.toString(16).padStart(2, '0'),
      ).join('');
      if (hash !== digest.toLowerCase()) throw new Error(t('set.binaryMismatch'));
      setChecked(
        'bash install.sh --upgrade --binary ./armilore-linux-' +
          (target === 62 ? 'amd64' : 'arm64') +
          ' --sha256 ' +
          hash,
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="border-t pt-4">
      <summary className="cursor-pointer font-medium">{t('set.offlineCheck')}</summary>
      <fieldset disabled={busy} className="mt-3 space-y-3">
        <p className="text-muted-foreground">{t('set.offlineHint')}</p>
        <NativeInput
          className="block w-full file:mr-2 file:cursor-pointer file:rounded-md file:bg-secondary file:px-3 file:py-2"
          aria-label={t('set.offlineCheck')}
          type="file"
          onChange={(e) => {
            setChecked('');
            setFile(e.target.files?.[0]);
          }}
        />
        <div className="flex gap-2">
          <Input
            aria-label="SHA-256"
            placeholder="SHA-256"
            value={digest}
            onChange={(e) => {
              setDigest(e.target.value.trim());
              setChecked('');
            }}
          />
          <AsyncButton
            variant="outline"
            disabled={!file || !/^[a-f0-9]{64}$/i.test(digest)}
            onClick={check}
          >
            {t('set.offlineCheck')}
          </AsyncButton>
        </div>
        {checked && (
          <div role="status">
            {t('common.success')}
            <code className="mt-2 block rounded-md bg-muted p-3 break-all select-all">
              {checked}
            </code>
          </div>
        )}
      </fieldset>
    </details>
  );
}

export function MaintenanceCard() {
  const { t } = useI18n();
  const { session } = useAuth();
  const confirm = useConfirm();
  const [scheduled, setScheduled] = useState(false);
  async function restart(host: boolean) {
    const title = t(host ? 'set.restartHost' : 'set.restartPanel');
    const description = t('set.restartHint');
    if (host && !(await confirm({ title, description, destructive: true }))) return;
    const phrase = host ? 'REBOOT' : 'armilore';
    if (!(await confirm({ title, description, destructive: true, typeToConfirm: phrase }))) return;
    await api.post('/panel/restart', { target: host ? 'host' : 'panel', confirm: phrase });
    setScheduled(true);
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('set.updateTitle')}</CardTitle>
      </CardHeader>
      <CardContent className="max-w-[780px] space-y-4 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span>
            Armilore v{session?.version} {session?.build_id && '· ' + session.build_id}
          </span>
          <Button
            variant="outline"
            onClick={() => document.getElementById('panel-version-dialog-trigger')?.click()}
          >
            {t('set.updateTitle')}
          </Button>
        </div>
        <OfflineCheck />
        {scheduled ? (
          <p role="status">{t('set.scheduled')}</p>
        ) : (
          <div className="flex flex-wrap gap-3 border-t pt-4">
            <AsyncButton variant="outline" onClick={() => restart(false)}>
              {t('set.restartPanel')}
            </AsyncButton>
            <AsyncButton variant="destructive" onClick={() => restart(true)}>
              {t('set.restartHost')}
            </AsyncButton>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
