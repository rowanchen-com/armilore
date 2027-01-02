import { useState } from 'react';
import { toast } from 'sonner';
import { AsyncButton } from '@/components/common/async-button';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogPresence,
  DialogContent,
  DialogBody,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import {
  Table,
  TableRow,
  TableHead,
  TableHeader,
  TableCell,
  TableBody,
} from '@/components/ui/table';
import { useI18n } from '@/hooks/use-i18n';
import { useConfirm } from '@/hooks/use-confirm';
import { api } from '@/lib/api';
import type { AcmeDns } from './acme';

const initial = { id: '', name: '@', kind: 'A', value: '', ttl: 600, priority: 10, line: '' };
type RecordItem = typeof initial;
type Page = { zone: string; page: number; more: boolean; records: RecordItem[] };

export function DnsRecords({ account }: { account: AcmeDns }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  if (!['aliyun', 'cloudflare', 'dnspod'].includes(account.provider)) return null;
  return (
    <>
      <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
        {t('acme.records')}
      </Button>
      <DialogPresence>
        {open && <RecordDrawer account={account} close={() => setOpen(false)} />}
      </DialogPresence>
    </>
  );
}

function RecordDrawer({ account, close }: { account: AcmeDns; close: () => void }) {
  const { t } = useI18n();
  const confirm = useConfirm();
  const [domain, setDomain] = useState('');
  const [data, setData] = useState<Page>();
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<RecordItem>();
  const path = '/acme/dns-providers/' + account.id + '/records';
  async function load(zone: string, page: number) {
    setBusy(true);
    try {
      const result = await api.post<Pick<Page, 'records' | 'more'>>(path, {
        zone,
        page,
        action: 'list',
      });
      setDraft(undefined);
      setData({ ...result, zone, page });
    } finally {
      setBusy(false);
    }
  }
  async function save(record: RecordItem, remove = false) {
    if (!data || busy) return;
    const previous = data.records.find((item) => item.id === record.id);
    const action = remove ? 'delete' : previous ? 'update' : 'create';
    if (
      !(await confirm({
        title:
          t(remove ? 'common.delete' : previous ? 'common.edit' : 'common.create') +
          ' · ' +
          data.zone,
        description: [record.name, record.kind, record.value, record.ttl].join(' · '),
        destructive: remove,
      }))
    )
      return;
    setBusy(true);
    try {
      await api.post(path, { zone: data.zone, page: data.page, action, previous, record });
      setDraft(undefined);
      toast.success(t('common.changesSaved'));
      await load(data.zone, data.page);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v && !busy) close();
      }}
    >
      <DialogContent drawer className="sm:max-w-5xl" allowOutsideInteraction={!busy}>
        <DialogHeader>
          <DialogTitle>
            {t('acme.records')} · {account.name}
          </DialogTitle>
        </DialogHeader>
        <DialogBody>
          <fieldset className="grid min-w-0 gap-4 text-sm" disabled={busy}>
            <div className="flex flex-wrap gap-2">
              <Input
                className="max-w-sm"
                aria-label={t('acme.domains')}
                placeholder="example.org"
                value={domain}
                disabled={!!draft}
                onChange={(e) => {
                  setDomain(e.target.value);
                  setData(undefined);
                }}
              />
              <AsyncButton
                variant="outline"
                disabled={!domain.trim() || !!draft}
                onClick={() => load(domain.trim(), 1)}
              >
                {t('common.refresh')}
              </AsyncButton>
              {data && !draft && (
                <Button onClick={() => setDraft(initial)}>{t('common.create')}</Button>
              )}
            </div>
            {draft && data && (
              <div className="grid gap-3 rounded-xl border p-4 sm:grid-cols-2">
                <label className="grid gap-1">
                  {t('common.name')} · {data.zone}
                  <Input
                    value={draft.name}
                    onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  />
                </label>
                <label className="grid gap-1">
                  {t('acme.recordType')}
                  <NativeSelect
                    value={draft.kind}
                    onChange={(e) => setDraft({ ...draft, kind: e.target.value })}
                  >
                    {['A', 'AAAA', 'CNAME', 'TXT', 'MX'].map((v) => (
                      <NativeSelectOption key={v} value={v}>
                        {v}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                </label>
                <label className="grid gap-1 sm:col-span-2">
                  {t('acme.recordValue')}
                  <Input
                    value={draft.value}
                    maxLength={4096}
                    onChange={(e) => setDraft({ ...draft, value: e.target.value })}
                  />
                </label>
                <label className="grid gap-1">
                  TTL
                  <Input
                    type="number"
                    min={account.provider === 'cloudflare' ? 1 : 60}
                    max={86400}
                    value={draft.ttl}
                    onChange={(e) => setDraft({ ...draft, ttl: Number(e.target.value) })}
                  />
                </label>
                {draft.kind === 'MX' && (
                  <label className="grid gap-1">
                    MX · {t('acme.priority')}
                    <Input
                      type="number"
                      min={0}
                      max={65535}
                      value={draft.priority}
                      onChange={(e) => setDraft({ ...draft, priority: Number(e.target.value) })}
                    />
                  </label>
                )}
                <div className="flex justify-end gap-2 sm:col-span-2">
                  <Button variant="outline" onClick={() => setDraft(undefined)}>
                    {t('common.cancel')}
                  </Button>
                  <AsyncButton disabled={!draft.name || !draft.value} onClick={() => save(draft)}>
                    {t('common.save')}
                  </AsyncButton>
                </div>
              </div>
            )}
            {data && (
              <>
                <Table>
                  <TableHeader>
                    <TableRow>
                      {[
                        t('common.name'),
                        t('acme.recordType'),
                        t('acme.recordValue'),
                        'TTL',
                        t('common.actions'),
                      ].map((k) => (
                        <TableHead key={k}>{k}</TableHead>
                      ))}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {data.records.map((item) => (
                      <TableRow key={item.id}>
                        <TableCell className="max-w-40 whitespace-normal wrap-anywhere">
                          {item.name}
                        </TableCell>
                        <TableCell>
                          {item.kind}
                          {item.kind === 'MX' ? ' · ' + item.priority : ''}
                        </TableCell>
                        <TableCell className="max-w-72 whitespace-normal wrap-anywhere">
                          {item.value}
                        </TableCell>
                        <TableCell>{item.ttl}</TableCell>
                        <TableCell>
                          <Button
                            disabled={!!draft}
                            size="sm"
                            variant="link"
                            onClick={() => setDraft(item)}
                          >
                            {t('common.edit')}
                          </Button>
                          <AsyncButton
                            disabled={!!draft}
                            className="text-destructive"
                            size="sm"
                            variant="link"
                            onClick={() => save(item, true)}
                          >
                            {t('common.delete')}
                          </AsyncButton>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
                {!data.records.length && (
                  <p className="text-center text-muted-foreground">{t('common.empty')}</p>
                )}
                <div className="flex items-center justify-end gap-2">
                  <AsyncButton
                    size="sm"
                    variant="outline"
                    disabled={data.page <= 1 || !!draft}
                    onClick={() => load(data.zone, data.page - 1)}
                  >
                    {t('common.previousPage')}
                  </AsyncButton>
                  {data.page}
                  <AsyncButton
                    size="sm"
                    variant="outline"
                    disabled={!data.more || !!draft}
                    onClick={() => load(data.zone, data.page + 1)}
                  >
                    {t('common.nextPage')}
                  </AsyncButton>
                </div>
              </>
            )}
          </fieldset>
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
