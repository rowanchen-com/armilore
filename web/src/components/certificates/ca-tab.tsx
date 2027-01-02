import { useCallback, useState } from 'react';
import { toast } from 'sonner';
import { CertificatePemFields } from '@/components/common/certificate-pem-fields';
import { AsyncButton } from '@/components/common/async-button';
import { Button } from '@/components/ui/button';
import { CardContent } from '@/components/ui/card';
import {
  Dialog,
  DialogBody,
  DialogHeader,
  DialogTitle,
  DialogContent,
  DialogFooter,
  DialogPresence,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import {
  Table,
  TableBody,
  TableRow,
  TableHead,
  TableHeader,
  TableCell,
} from '@/components/ui/table';
import { useI18n } from '@/hooks/use-i18n';
import { useConfirm } from '@/hooks/use-confirm';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { api, postAttachment } from '@/lib/api';
import { formatTimestamp } from '@/lib/format';

const labels = {
  name: 'common.name',
  common_name: 'cert.subjectCn',
  organization: 'cert.organization',
  org_unit: 'cert.unit',
  country: 'cert.country',
  province: 'cert.province',
  city: 'cert.city',
} as const;
const fields = Object.keys(labels) as (keyof typeof labels)[];
interface Authority extends Record<keyof typeof labels, string> {
  id: number;
  key_algorithm: string;
  fingerprint: string;
  not_before: number;
  not_after: number;
  issued: number;
}

function useAuthorities() {
  const [items, setItems] = useState<Authority[]>([]);
  const load = useCallback(async (read: PollFetcher) => {
    setItems(await read<Authority[]>('/certificates/authorities'));
  }, []);
  const { refresh, loadError } = usePolling(load, { pollMs: 0, delayMs: 0 });
  return { items, refresh, loadError };
}

export function AuthoritySelect({ value, change }: { value: number; change: (v: number) => void }) {
  const { t } = useI18n();
  const { items, loadError } = useAuthorities();
  const [opened] = useState(() => Date.now() / 1000);
  return (
    <label className="grid gap-1.5 text-sm">
      {t('cert.authorities')}
      <NativeSelect value={value} onChange={(e) => change(Number(e.target.value))}>
        <NativeSelectOption value={0}>{t('cert.selfSigned')}</NativeSelectOption>
        {value !== 0 && !items.some((a) => a.id === value) && (
          <NativeSelectOption value={value} disabled>
            CA #{value}
          </NativeSelectOption>
        )}
        {items.map((a) => (
          <NativeSelectOption key={a.id} value={a.id} disabled={a.not_after <= opened}>
            {a.name} · {formatTimestamp(a.not_after)}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      {loadError && <span role="alert">{loadError}</span>}
    </label>
  );
}

export function CaTab() {
  const { t } = useI18n();
  const confirm = useConfirm();
  const { items, refresh, loadError } = useAuthorities();
  const [mode, setMode] = useState<'new' | 'import' | Authority>();
  const close = () => setMode(undefined);
  return (
    <CardContent className="space-y-4">
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => setMode('new')}>{t('common.create')} CA</Button>
        <Button variant="outline" onClick={() => setMode('import')}>
          {t('cert.importRoot')}
        </Button>
        <Button variant="ghost" onClick={() => refresh()}>
          {t('common.refresh')}
        </Button>
      </div>
      {loadError && <p role="alert">{loadError}</p>}
      <Table>
        <TableHeader>
          <TableRow>
            {(
              [
                'common.name',
                'cert.subjectCn',
                'cert.organization',
                'cert.algorithm',
                'web.certExpires',
                'common.actions',
              ] as const
            ).map((k) => (
              <TableHead key={k}>{t(k)}</TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {items.map((ca) => (
            <TableRow key={ca.id}>
              <TableCell>{ca.name}</TableCell>
              <TableCell>{ca.common_name}</TableCell>
              <TableCell>{ca.organization}</TableCell>
              <TableCell>{ca.key_algorithm}</TableCell>
              <TableCell>{formatTimestamp(ca.not_after)}</TableCell>
              <TableCell>
                <div className="flex items-center gap-1">
                  <Button size="sm" variant="link" onClick={() => setMode(ca)}>
                    {t('cert.details')}
                  </Button>
                  <AsyncButton
                    size="sm"
                    variant="link"
                    onClick={async () => {
                      const response = await postAttachment(
                        '/certificates/authorities/' + ca.id + '/download',
                      );
                      const link = document.createElement('a');
                      link.download = 'ca-' + ca.id + '.crt';
                      link.href = URL.createObjectURL(await response.blob());
                      link.click();
                      window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
                    }}
                  >
                    {t('fs.download')} .crt
                  </AsyncButton>
                  <AsyncButton
                    size="sm"
                    variant="link"
                    className="text-destructive"
                    disabled={ca.issued > 0}
                    onClick={async () => {
                      if (
                        !(await confirm({
                          title: t('web.certDeleteTitle', { name: ca.name }),
                          description: t('web.certDeleteDesc'),
                          destructive: true,
                        }))
                      )
                        return;
                      await api.delete('/certificates/authorities/' + ca.id);
                      refresh();
                    }}
                  >
                    {t('common.delete')}
                    {ca.issued > 0 ? ' (' + ca.issued + ')' : ''}
                  </AsyncButton>
                </div>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {!items.length && !loadError && (
        <div className="text-center text-sm text-muted-foreground">{t('common.empty')}</div>
      )}
      <DialogPresence>
        {mode && <CaEditor mode={mode} close={close} refresh={refresh} />}
      </DialogPresence>
    </CardContent>
  );
}

function CaEditor({
  mode,
  close,
  refresh,
}: {
  mode: 'new' | 'import' | Authority;
  close: () => void;
  refresh: () => void;
}) {
  const { t } = useI18n();
  const [cert, setCert] = useState('');
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({
    name: '',
    common_name: '',
    country: '',
    province: '',
    city: '',
    organization: '',
    org_unit: '',
    validity_days: 3650,
    key_type: 'ecdsa_p256',
  });
  const detail = typeof mode === 'object' ? mode : undefined;
  async function save() {
    if (busy) return;
    setBusy(true);
    try {
      await api.post(
        '/certificates/authorities',
        mode === 'import' ? { name: form.name, cert_pem: cert, key_pem: secret } : form,
      );
      toast.success(t('common.success'));
      refresh();
      close();
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogContent drawer allowOutsideInteraction={!busy}>
        <DialogHeader>
          <DialogTitle>
            {detail?.name ?? (mode === 'new' ? t('cert.authorities') : t('cert.importRoot'))}
          </DialogTitle>
        </DialogHeader>
        <DialogBody>
          {detail ? (
            <dl className="grid grid-cols-[auto_1fr] gap-3 text-sm wrap-anywhere">
              {fields.map((k) => (
                <div key={k} className="contents">
                  <dt className="text-muted-foreground">{t(labels[k])}</dt>
                  <dd>{detail[k] || '—'}</dd>
                </div>
              ))}
              <dt>{t('cert.algorithm')}</dt>
              <dd>{detail.key_algorithm}</dd>
              <dt>SHA-256</dt>
              <dd className="font-mono">{detail.fingerprint}</dd>
              <dt>{t('cert.validity')}</dt>
              <dd>
                {formatTimestamp(detail.not_before)} — {formatTimestamp(detail.not_after)}
              </dd>
            </dl>
          ) : (
            <fieldset disabled={busy} className="grid gap-4 text-sm sm:grid-cols-2">
              {fields
                .filter((k) => mode === 'new' || k === 'name')
                .map((k) => (
                  <label key={k} className="grid gap-1.5">
                    {t(labels[k])}
                    <Input
                      required={k === 'name' || k === 'common_name'}
                      maxLength={k === 'country' ? 2 : 64}
                      value={form[k]}
                      onChange={(e) => setForm({ ...form, [k]: e.target.value })}
                    />
                  </label>
                ))}
              {mode === 'import' ? (
                <div className="space-y-4 sm:col-span-2">
                  <CertificatePemFields
                    files
                    cert={cert}
                    privateKey={secret}
                    onCert={setCert}
                    onKey={setSecret}
                  />
                </div>
              ) : (
                <>
                  <label className="grid gap-1.5">
                    {t('cert.customDays')}
                    <Input
                      type="number"
                      min={1}
                      max={36500}
                      value={form.validity_days}
                      onChange={(e) => setForm({ ...form, validity_days: Number(e.target.value) })}
                    />
                  </label>
                  <label className="grid gap-1.5">
                    {t('cert.algorithm')}
                    <NativeSelect
                      value={form.key_type}
                      onChange={(e) => setForm({ ...form, key_type: e.target.value })}
                    >
                      <NativeSelectOption value="ecdsa_p256">ECDSA P-256</NativeSelectOption>
                      <NativeSelectOption value="ecdsa_p384">ECDSA P-384</NativeSelectOption>
                      <NativeSelectOption value="rsa_2048">RSA 2048</NativeSelectOption>
                      <NativeSelectOption value="rsa_4096">RSA 4096</NativeSelectOption>
                    </NativeSelect>
                  </label>
                </>
              )}
            </fieldset>
          )}
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" disabled={busy} onClick={close}>
            {t('common.close')}
          </Button>
          {!detail && (
            <AsyncButton
              onClick={save}
              disabled={
                !form.name.trim() ||
                (mode === 'new'
                  ? !form.common_name.trim() || form.validity_days < 1 || form.validity_days > 36500
                  : !cert.trim() || !secret.trim())
              }
            >
              {t('common.save')}
            </AsyncButton>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
