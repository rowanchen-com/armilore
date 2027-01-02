import { lazy, Suspense, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { AsyncButton } from '@/components/common/async-button';
import { CopyButton } from '@/components/common/copy-button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Spinner } from '@/components/ui/spinner';
import type { ConfigEditorHandle } from '@/components/common/config-editor';
import { useConfirm } from '@/hooks/use-confirm';
import { useI18n } from '@/hooks/use-i18n';
import { errorMessage } from '@/lib/api';
import { formatBytes } from '@/lib/format';
import { formatJson } from '@/lib/format-json';
import {
  byteCount,
  duration,
  examples,
  prepared,
  read,
  ttlLabel,
  validKey,
  type Change,
  type KeyDocument,
  type Kind,
  type Selection,
  type Target,
} from './data';

const ConfigEditor = lazy(() => import('@/components/common/config-editor'));

interface Props {
  target: Target;
  selection: Selection;
  disabled: boolean;
  remaining?: number;
  change: (op: Change) => Promise<void>;
  close: () => void;
}

const labels = {
  create: 'kv.create',
  update: 'kv.edit',
  rename: 'kv.rename',
  expire: 'kv.expire',
} as const;
const hints = {
  string: 'kv.stringHelp',
  list: 'kv.listHelp',
  set: 'kv.setHelp',
  hash: 'kv.hashHelp',
  zset: 'kv.zsetHelp',
} as const;

export function KeyDialog({ target, selection, disabled, remaining, change, close }: Props) {
  const { t } = useI18n();
  const id = useId();
  const confirm = useConfirm();
  const editor = useRef<ConfigEditorHandle>(null);
  const { profile, db, server_id } = target;
  const { action } = selection;
  const row = selection.action === 'create' ? undefined : selection.row;
  const editing = action === 'update';
  const expired = remaining === 0;
  const [name, setName] = useState(row?.key ?? '');
  const initialTtl =
    row && row.ttl_ms >= 0 ? String(Math.max(1, Math.ceil(row.ttl_ms / 1000))) : '0';
  const [ttl, setTtl] = useState(initialTtl);
  const [type, setType] = useState<Kind>('string');
  const [data, setData] = useState<KeyDocument>();
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>('');
  const [generation, refresh] = useState(0);
  const [original, setOriginal] = useState('');
  const kind = row?.kind ?? type;
  const ready = !editing || !!data;
  const editable = !editing || !!data?.revision;
  const jsonString = editing && data?.kind === 'string' && !!data.value?.includes('\r');

  useEffect(() => {
    if (!editing || !row) return;
    const controller = new AbortController();
    const { signal } = controller;
    void read({ profile, db, server_id }, row.key, signal)
      .then((doc) => {
        if (signal.aborted) return;
        if (doc.kind !== row.kind) {
          setError(null);
          return;
        }
        const raw = doc.value ?? '';
        const value =
          doc.kind === 'string'
            ? raw.includes('\r')
              ? JSON.stringify(raw)
              : raw
            : raw
              ? JSON.stringify(JSON.parse(raw), null, 2)
              : '';
        setOriginal(value);
        setText(value);
        setData(doc);
      })
      .catch((err: unknown) => {
        if (!signal.aborted) setError(errorMessage(err));
      });
    return () => controller.abort();
  }, [profile, db, server_id, row, editing, generation]);

  const seconds = duration(ttl);
  const json = kind !== 'string' || jsonString || /^\s*[[{]/.test(text);
  const { value, size } = useMemo(() => {
    let value = prepared(kind, text);
    if (jsonString) {
      try {
        const parsed: unknown = JSON.parse(text);
        value = typeof parsed === 'string' ? parsed : null;
      } catch {
        value = null;
      }
    }
    return { value, size: value === null ? null : byteCount(value) };
  }, [kind, text, jsonString]);
  const invalid = size === null || size > 262144;
  const [formatError, setFormatError] = useState<string>();
  async function dismiss() {
    const dirty = editing
      ? editable && text !== original
      : action === 'create'
        ? !!name || (!!text && text !== examples[type]) || ttl !== '0'
        : action === 'rename'
          ? name !== row?.key
          : ttl !== initialTtl;
    if (
      !dirty ||
      (await confirm({
        title: t('fs.discard'),
        confirmText: t('fs.discardConfirm'),
        destructive: true,
      }))
    )
      close();
  }
  const allow =
    action === 'rename'
      ? validKey(name) && name !== row?.key
      : action === 'expire'
        ? seconds !== null && (ttl !== '0' || initialTtl !== '0')
        : action === 'create'
          ? validKey(name) && !invalid && seconds !== null
          : editable && !invalid && text !== original;
  async function save() {
    if (!allow) return;
    if (action === 'create' && value !== null && seconds !== null)
      return change({ action, key: name, kind, value, ttl: seconds });
    if (!row) return;
    const key = row.key;
    if (action === 'expire' && seconds !== null) return change({ action, key, kind, ttl: seconds });
    if (action === 'rename') return change({ action, key, kind, name });
    if (action === 'update' && value !== null && data?.revision)
      return change({ action, key, kind, value, revision: data.revision });
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !disabled) void dismiss();
      }}
    >
      <DialogContent showCloseButton={!disabled} className={editing || !row ? 'max-w-2xl' : ''}>
        <DialogHeader>
          <DialogTitle>{t(labels[action])}</DialogTitle>
          <DialogDescription className="break-all">
            {profile.name} · DB{db}
            {row && ' · ' + row.kind}
          </DialogDescription>
        </DialogHeader>
        <fieldset disabled={disabled} className="min-w-0 space-y-4">
          {row && (
            <div className="flex items-center justify-between gap-2 rounded-md bg-muted/60 px-3 py-2">
              <span className="max-h-16 overflow-auto font-mono text-sm break-all whitespace-pre-wrap select-text">
                {row.key || '""'}
              </span>
              <CopyButton text={row.key} size="icon-xs" variant="ghost" />
            </div>
          )}
          {!row && (
            <div className="space-y-1.5">
              <Label htmlFor={id + '-kind'}>{t('kv.kind')}</Label>
              <NativeSelect
                id={id + '-kind'}
                value={type}
                onChange={(e) => {
                  const next = e.target.value as Kind;
                  if (!text || text === examples[type]) setText(examples[next]);
                  setType(next);
                }}
              >
                {Object.keys(examples).map((k) => (
                  <NativeSelectOption key={k} value={k}>
                    {k}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </div>
          )}
          {(!row || action === 'rename') && (
            <div className="space-y-1.5">
              <Label htmlFor={id + '-key'}>
                {t(action === 'rename' ? 'kv.newName' : 'kv.key')}
              </Label>
              <Input
                id={id + '-key'}
                className="font-mono"
                value={name}
                spellCheck={false}
                autoComplete="off"
                aria-invalid={!!name && !validKey(name)}
                onChange={(e) => setName(e.target.value)}
              />
              {!!name && !validKey(name) && (
                <p className="text-xs text-destructive">{t('kv.badKey')}</p>
              )}
            </div>
          )}
          {error !== '' ? (
            <div
              role="alert"
              className="flex items-center justify-between gap-2 text-sm text-destructive"
            >
              {error ?? t('kv.changed')}
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setError('');
                  refresh((g) => g + 1);
                }}
              >
                {t('common.refresh')}
              </Button>
            </div>
          ) : !ready ? (
            <div className="flex items-center justify-center gap-2 py-6">
              <Spinner />
              {t('common.loading')}
            </div>
          ) : (
            (!row || editing) && (
              <div className="min-w-0 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                  <span id={id + '-value-label'} className="text-sm font-medium text-foreground">
                    {t('kv.value')}
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    {data && <span>TTL · {ttlLabel(remaining ?? data.ttl_ms, t)}</span>}
                    {editable && size !== null && <span>{formatBytes(size)}</span>}
                    {editable && json && !jsonString && (
                      <Button
                        size="xs"
                        variant="ghost"
                        type="button"
                        onClick={() => {
                          const formatted = formatJson(text);
                          if (formatted === null) setFormatError(text);
                          else if (formatted !== text) editor.current?.replaceText(formatted);
                        }}
                      >
                        {t('kv.format')}
                      </Button>
                    )}
                    {editable && value !== null && (
                      <CopyButton text={value} variant="ghost" size="icon-xs" />
                    )}
                  </div>
                </div>
                {(editable || data?.value != null) && (
                  <Suspense
                    fallback={
                      <div className="grid h-48 place-items-center">
                        <Spinner />
                      </div>
                    }
                  >
                    <ConfigEditor
                      ref={editor}
                      key={kind}
                      id={id + '-value'}
                      initial={text}
                      syntax={json ? 'json' : 'plain'}
                      className="h-[min(30dvh,18rem)]"
                      readOnly={!editable || disabled}
                      onChange={setText}
                    />
                  </Suspense>
                )}
                {editable ? (
                  <>
                    {formatError === text && (
                      <p role="alert" className="text-xs text-destructive">
                        {t('kv.formatError')}
                      </p>
                    )}
                    <p
                      className={
                        'text-xs leading-relaxed ' +
                        (invalid ? 'text-destructive' : 'text-muted-foreground')
                      }
                    >
                      {size !== null && size > 262144
                        ? t('kv.large')
                        : jsonString
                          ? t('kv.jsonString')
                          : t(hints[kind as Kind])}
                    </p>
                    {editing && <p className="text-xs text-muted-foreground">{t('kv.keepTTL')}</p>}
                  </>
                ) : (
                  <p className="rounded-md border px-3 py-4 text-sm text-muted-foreground">
                    {t(
                      data?.protected_fields
                        ? 'kv.fieldExpiry'
                        : data?.value != null
                          ? 'kv.preview'
                          : 'kv.readOnly',
                    )}{' '}
                    {data?.length != null &&
                      (kind === 'string'
                        ? formatBytes(data.length)
                        : t('common.totalCount', { total: data.length }))}
                  </p>
                )}
              </div>
            )
          )}
          {(!row || action === 'expire') && (
            <div className="space-y-2">
              <Label htmlFor={id + '-ttl'}>{t('kv.seconds')}</Label>
              <div className="flex flex-wrap items-center gap-1">
                <Input
                  className="min-w-28 flex-1 tabular-nums"
                  id={id + '-ttl'}
                  type="number"
                  min={0}
                  max={4294967295}
                  step="1"
                  value={ttl}
                  aria-invalid={seconds === null}
                  onChange={(e) => setTtl(e.target.value)}
                />
                {[0, 3600, 86400, 604800].map((n) => (
                  <Button
                    type="button"
                    key={n}
                    variant={seconds === n ? 'secondary' : 'ghost'}
                    size="xs"
                    onClick={() => setTtl(String(n))}
                  >
                    {n === 0
                      ? t('kv.permanent')
                      : n === 3600
                        ? t('common.durationHours', { count: 1 })
                        : t('common.durationDays', { count: n / 86400 })}
                  </Button>
                ))}
              </div>
              <p className="text-xs text-muted-foreground">{t('kv.ttlHelp')}</p>
            </div>
          )}
        </fieldset>
        <DialogFooter>
          {expired && (
            <span role="status" className="mr-auto self-center text-sm text-destructive">
              {t('kv.expired')}
            </span>
          )}
          <Button variant="outline" onClick={() => void dismiss()} disabled={disabled}>
            {t(editable ? 'common.cancel' : 'common.close')}
          </Button>
          {ready && editable && (
            <AsyncButton disabled={!allow || disabled || expired} onClick={save}>
              {t(row ? 'common.save' : 'common.create')}
            </AsyncButton>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
