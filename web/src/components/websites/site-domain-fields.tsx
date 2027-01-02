import { useId, useState } from 'react';
import { NativeInput } from '@/components/ui/native-input';
import { Button } from '@/components/ui/button';
import {
  DialogPresence,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { bindingLine, inspectBindings, parseBinding, type BindingRow } from './site-bindings';
import { Textarea } from '@/components/ui/textarea';
import { useI18n } from '@/hooks/use-i18n';
import { DomainRows } from './domain-rows';
import { SITE_DOMAIN_LIMIT, siteName } from './domain-values';
import type { useSiteAddress } from './use-site-address';

type Props = ReturnType<typeof useSiteAddress>['names'] & {
  placeholder?: string;
  autoFocus?: boolean;
  maxLength?: number;
  onBatchApply?: () => void;
  onPrimaryChange?: () => void;
  showFirewall?: boolean;
};

export function SiteDomainFields({
  rows,
  ports,
  setRows,
  openPorts,
  setOpenPorts,
  https,
  automaticHttps,
  openHttps,
  setOpenHttps,
  showFirewall,
  onPrimaryChange,
  issues,
  onBatchApply,
  ...props
}: Props) {
  const { t } = useI18n();
  const [draft, setDraft] = useState<string>();
  const id = useId();
  const lines = draft?.split(/\r\n?|\n/).map((value) => value.trim()) ?? [];
  const parsed = lines.map((line) => parseBinding(line, ports));
  const filled = parsed.filter((row) => row.domain);
  const tooMany = filled.length > SITE_DOMAIN_LIMIT;
  const tooLong = props.maxLength && siteName(filled[0]?.domain ?? '').length > props.maxLength;
  const errors = tooMany ? [] : inspectBindings(parsed, ports).issues;
  const badLine = errors.findIndex(Boolean);
  const issue = tooMany
    ? t('web.aliasLimit')
    : tooLong
      ? t('web.siteNameLength')
      : badLine >= 0
        ? `#${badLine + 1} · ${t(errors[badLine]!, ports)}`
        : '';
  function apply(next: BindingRow[]) {
    if (next[0].domain !== rows[0].domain) onPrimaryChange?.();
    setRows(next);
  }
  function changeRow(index: number, value: BindingRow) {
    apply(rows.map((row, i) => (i === index ? value : row)));
  }
  function options(index: number) {
    const row = rows[index];
    const port = Number(row.port);
    const field = t('apps.port') + ' ' + (index + 1);
    return (
      <div className="order-last flex w-full min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-sm @[31rem]:order-none @[31rem]:w-auto">
        <label className="inline-flex items-center gap-1.5">
          <span className="text-xs text-muted-foreground">{t('apps.port')}</span>
          <Input
            id={id + '-port-' + index}
            aria-label={field}
            title={field}
            placeholder={t('apps.port')}
            className="w-20 tabular-nums"
            inputMode="numeric"
            autoComplete="off"
            value={row.port}
            aria-invalid={issues[index] === 'apps.portRange'}
            onChange={(event) => {
              const value = event.currentTarget.value;
              const n = Number(value);
              changeRow(index, {
                ...row,
                port: value,
                automaticPort: false,
                ssl: n === ports.https || (n !== ports.http && row.ssl),
              });
            }}
          />
        </label>
        <label className="inline-flex min-h-control items-center gap-1.5 select-none">
          <NativeInput
            id={id + '-https-' + index}
            type="checkbox"
            className="size-4 accent-primary"
            checked={row.ssl}
            aria-label={'HTTPS ' + (index + 1)}
            onChange={(event) => {
              const ssl = event.currentTarget.checked;
              if (port === ports.http || port === ports.https) {
                changeRow(index, { ...row, port: String(ssl ? ports.https : ports.http), ssl });
              } else {
                apply(rows.map((r) => (Number(r.port) === port ? { ...r, ssl } : r)));
              }
            }}
          />
          HTTPS
        </label>
        {showFirewall && (
          <label className="inline-flex min-h-control items-center gap-1.5 select-none">
            <NativeInput
              id={id + '-open-' + index}
              type="checkbox"
              className="size-4 accent-primary"
              aria-label={t('web.allowFirewall') + ' ' + (index + 1)}
              checked={openPorts.includes(port)}
              disabled={!row.domain.trim() || !!issues[index]}
              onChange={(event) =>
                setOpenPorts(
                  event.currentTarget.checked
                    ? [...openPorts, port]
                    : openPorts.filter((p) => p !== port),
                )
              }
            />
            {t('web.allowFirewall')}
          </label>
        )}
      </div>
    );
  }
  return (
    <>
      <DomainRows
        {...props}
        required
        label={t('web.domain')}
        limit={SITE_DOMAIN_LIMIT}
        limitMessage={t('web.aliasLimit')}
        values={rows.map((row) => row.domain)}
        lineValues={rows.map(bindingLine)}
        commitLine={(index, value) => {
          // Wait for the entire port. Splitting on each key would turn :8080 into :8.
          const parsed = parseBinding(value, ports);
          if (parsed.domain === value.trim()) return false;
          const explicit = /^https?:\/\//i.test(value.trim()) || /:\d+\/?$/.test(value.trim());
          changeRow(index, explicit ? parsed : { ...rows[index], domain: parsed.domain });
          return true;
        }}
        removeRow={(index) => apply(rows.filter((_, i) => i !== index))}
        rowExtras={options}
        rowHint={(index) => {
          const raw = rows[index].domain.trim();
          const normalized = siteName(raw);
          return normalized && normalized !== raw.toLowerCase().replace(/\.+$/, '') ? (
            <p className="font-mono text-xs text-muted-foreground wrap-anywhere">{normalized}</p>
          ) : null;
        }}
        issues={issues}
        issueParams={ports}
        onChange={(values) =>
          apply(
            values.map((domain, index) => {
              const row = rows[index];
              if (row?.domain === domain) return row;
              if (!row) return parseBinding(domain, ports);
              return { ...row, domain };
            }),
          )
        }
        editLines={(values) => setDraft(values.join('\n'))}
      />
      {(rows.length > 1 || https) && (
        <p className="text-xs text-muted-foreground">
          {t('web.sharedPorts')}
          {https &&
            rows.some((r) => r.domain.trim() && Number(r.port) === ports.http) &&
            ' ' + t('web.auto443', ports)}
        </p>
      )}
      {showFirewall && automaticHttps && (
        <label className="inline-flex items-center gap-1.5 text-sm">
          <NativeInput
            id={id + '-open-https'}
            type="checkbox"
            className="size-4 accent-primary"
            checked={openHttps}
            onChange={(event) => setOpenHttps(event.currentTarget.checked)}
          />
          {t('web.allowFirewall')} {ports.https} (HTTPS)
        </label>
      )}
      <DialogPresence>
        {draft !== undefined && (
          <Dialog
            open
            onOpenChange={(open) => {
              if (!open) setDraft(undefined);
            }}
          >
            <DialogContent aria-describedby={id + '-hint'}>
              <DialogHeader>
                <DialogTitle>{t('web.batchDomains')}</DialogTitle>
              </DialogHeader>
              <label id={id + '-hint'} htmlFor={id} className="mb-2 block text-sm">
                {t('web.bindingLines')}
              </label>
              <Textarea
                id={id}
                value={draft}
                autoFocus
                rows={7}
                spellCheck={false}
                autoCapitalize="none"
                autoComplete="off"
                className="max-h-[45vh] min-h-36 font-mono text-sm"
                placeholder={
                  'example.com\nwww.example.com:' +
                  ports.http +
                  '\nhttps://www.example.com:' +
                  ports.https
                }
                aria-invalid={!!issue}
                aria-describedby={id + '-status'}
                onChange={(event) => setDraft(event.target.value)}
              />
              <div
                role="status"
                id={id + '-status'}
                className="mt-2 flex justify-between gap-3 text-xs"
              >
                <span className="text-destructive">{issue}</span>
                <span className="shrink-0 text-muted-foreground">
                  {filled.length} / {SITE_DOMAIN_LIMIT}
                </span>
              </div>
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setDraft(undefined)}>
                  {t('common.cancel')}
                </Button>
                <Button
                  type="button"
                  disabled={!filled.length || !!issue}
                  onClick={() => {
                    apply(filled);
                    onBatchApply?.();
                    setDraft(undefined);
                  }}
                >
                  {t('common.confirm')}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        )}
      </DialogPresence>
    </>
  );
}
