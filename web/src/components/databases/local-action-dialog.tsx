import { useState } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/hooks/use-i18n';
import { formatBytes, formatTimestamp } from '@/lib/format';
import { pickLocalized } from '@/lib/apps/fields';
import type { AppAction, InstalledAppInstance } from '@/lib/apps/types';
import { AccountPassword } from './account-fields';
import type { Inventory, Selection } from './local-databases';

interface Props {
  instance: InstalledAppInstance;
  snapshot: Inventory;
  operation: Selection;
  title: string;
  busy: boolean;
  run: (spec: AppAction, values: Record<string, string>, revision?: string) => Promise<void>;
  onClose: () => void;
}

export function LocalActionDialog({
  instance,
  snapshot,
  operation,
  title,
  busy,
  run,
  onClose,
}: Props) {
  const { t, locale } = useI18n();
  const [target, setTarget] = useState('');
  const [targetMode, setTargetMode] = useState('existing');
  const [confirmation, setConfirmation] = useState('');
  const [withAccount, enable] = useState(false);
  const [user, setUser] = useState<string>();
  const op = operation.action;
  const canProvision = op === 'create' && instance.actions.some((a) => a.id === 'provision');
  const provision = canProvision && withAccount;
  const actionSpec = instance.actions.find((a) => a.id === (provision ? 'provision' : op));
  const removing = op === 'drop' || op === 'drop-user';
  const typed = removing || op === 'restore' || op === 'revoke';
  const restoreNew = op === 'restore' && targetMode === 'create';
  const creating = op === 'create' || restoreNew;
  const taken =
    creating && snapshot.databases.some(([name]) => name.toLowerCase() === target.toLowerCase());
  const username = user ?? (provision ? target.slice(0, 31) : '');
  const creatingUser = provision || op === 'user';
  const conflict = creatingUser && snapshot.accounts.some(([name]) => name === username);
  const linked = creatingUser && snapshot.linked_accounts.includes(username);
  const validTarget =
    (!creating || (/^[a-z][a-z0-9_]{0,47}$/.test(target) && !taken)) &&
    (!creatingUser || (/^[a-z][a-z0-9_]{0,30}$/.test(username) && !conflict && !linked));
  const expected = removing ? operation.name : target;
  if (!actionSpec) return null;
  async function execute(form: HTMLFormElement) {
    if (!validTarget || !actionSpec || busy || (typed && (!expected || confirmation !== expected)))
      return;
    if (op === 'restore' && !operation.archive) return;
    const params: Record<string, string> = {};
    for (const [key, value] of new FormData(form)) {
      if (typeof value === 'string') params[key] = value;
    }
    await run(actionSpec, params, operation.archive?.revision);
  }
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!busy && !v) onClose();
      }}
    >
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>
            {title} · {instance.app_name} · {instance.name}
          </DialogTitle>
        </DialogHeader>
        <form
          className="grid min-w-0 gap-4 text-sm"
          onSubmit={(e) => {
            e.preventDefault();
            void execute(e.currentTarget);
          }}
        >
          {canProvision && (
            <label className="flex cursor-pointer items-center gap-2 rounded-md border border-border/80 bg-muted/25 px-3 py-2.5 font-medium select-none">
              <input
                type="checkbox"
                className="size-4 shrink-0 accent-primary"
                checked={withAccount}
                disabled={busy}
                onChange={(event) => enable(event.target.checked)}
              />
              {t('acct.alsoCreate')}
            </label>
          )}
          {operation.archive && (
            <div className="space-y-1 rounded-lg border bg-muted/30 p-3 text-sm">
              <div className="break-all font-mono">{operation.archive.name}</div>
              <p className="text-muted-foreground">
                {formatTimestamp(operation.archive.modified)} ·{' '}
                {formatBytes(operation.archive.size)}
              </p>
              {!creating && <p>{t('sql.emptyTarget')}</p>}
              <input type="hidden" name="archive" value={operation.archive.name} />
            </div>
          )}
          {op === 'drop' && (
            <p className="text-destructive">
              {t('sql.dropHint')} {t('dbRemoval.pause')}
            </p>
          )}
          {op === 'drop-user' && <p className="text-destructive">{t('acct.deleteHint')}</p>}
          {actionSpec.fields?.map((f) => {
            const key = f.key;
            if (key === 'archive' && operation.archive) return null;
            const hint = pickLocalized(f.hint, locale, '');
            if (f.type === 'password') {
              return (
                <LocalPassword
                  key={key}
                  name={key}
                  pattern={f.pattern}
                  required={f.required}
                  hint={hint || t('sql.passwordRule')}
                />
              );
            }
            if (f.type === 'select') {
              const mode = key === 'target_mode' && op === 'restore';
              return (
                <label key={key} className="grid gap-1.5 font-medium">
                  {pickLocalized(f.label, locale, key)}
                  <NativeSelect
                    name={key}
                    required={f.required}
                    defaultValue={mode ? undefined : f.default}
                    value={mode ? targetMode : undefined}
                    disabled={busy}
                    onChange={
                      mode
                        ? (e) => {
                            setTargetMode(e.target.value);
                            setTarget('');
                            setConfirmation('');
                          }
                        : undefined
                    }
                  >
                    {f.options?.map((option) => (
                      <NativeSelectOption key={option} value={option}>
                        {pickLocalized(f.display?.[option], locale, option)}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                  {hint && (!mode || restoreNew) && (
                    <span className="text-xs text-muted-foreground">{hint}</span>
                  )}
                </label>
              );
            }
            const selectDb =
              key === 'database' &&
              ['restore', 'grant', 'revoke', 'user'].includes(operation.action);
            const fixed =
              !selectDb &&
              !!operation.name &&
              (key === 'user' || key === 'database' || key === 'archive');
            return (
              <label key={key} className="grid gap-1.5 font-medium">
                {key === 'database'
                  ? t('sql.database')
                  : key === 'user'
                    ? t('runtime.username')
                    : key === 'archive'
                      ? t('backups.fileName')
                      : pickLocalized(f.label, locale, key)}
                {key === 'database' && creating ? (
                  <>
                    <Input
                      required
                      autoFocus
                      name={key}
                      value={target}
                      maxLength={48}
                      disabled={busy}
                      pattern={f.pattern}
                      autoComplete="off"
                      aria-invalid={taken}
                      onChange={(event) => {
                        setTarget(event.target.value);
                        setConfirmation('');
                      }}
                    />
                    <span
                      className={
                        taken ? 'text-sm text-destructive' : 'text-xs text-muted-foreground'
                      }
                    >
                      {t(taken ? 'sql.exists' : 'sql.nameRule')}
                    </span>
                  </>
                ) : key === 'user' && creatingUser ? (
                  <>
                    <Input
                      required
                      autoFocus={op === 'user'}
                      name={key}
                      value={username}
                      maxLength={31}
                      pattern={f.pattern}
                      autoComplete="off"
                      aria-invalid={conflict || linked}
                      onChange={(e) => setUser(e.target.value)}
                    />
                    {(conflict || linked) && (
                      <span className="text-sm text-destructive" role="alert">
                        {t(linked ? 'acct.protected' : 'acct.exists')}
                      </span>
                    )}
                  </>
                ) : selectDb ? (
                  <NativeSelect
                    required
                    name={key}
                    value={target}
                    onChange={(e) => {
                      setTarget(e.target.value);
                      setConfirmation('');
                    }}
                  >
                    <NativeSelectOption value="">{t('sql.selectTarget')}</NativeSelectOption>
                    {snapshot.databases
                      .filter((r) => /^[a-z][a-z0-9_]{0,47}$/.test(r[0]))
                      .map((r) => (
                        <NativeSelectOption value={r[0]} key={r[0]}>
                          {r[0]}
                        </NativeSelectOption>
                      ))}
                  </NativeSelect>
                ) : (
                  <Input
                    name={key}
                    required={f.required}
                    readOnly={fixed}
                    defaultValue={fixed ? operation.name : undefined}
                    pattern={f.pattern}
                    autoComplete="off"
                    maxLength={key === 'user' ? 31 : key === 'database' ? 48 : undefined}
                  />
                )}
                {hint && <span className="text-xs text-muted-foreground">{hint}</span>}
                {!hint && !fixed && !selectDb && key !== 'database' && (
                  <span className="text-xs text-muted-foreground">{t('sql.nameRule')}</span>
                )}
              </label>
            );
          })}
          {typed && expected && validTarget && (
            <label className="grid gap-1.5 font-medium">
              {t('common.typeToConfirm', { text: expected })}
              <Input
                autoFocus={removing}
                value={confirmation}
                autoComplete="off"
                onChange={(e) => setConfirmation(e.target.value)}
              />
            </label>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={() => onClose()}>
              {t('common.cancel')}
            </Button>
            <Button
              type="submit"
              variant={actionSpec.destructive ? 'destructive' : 'default'}
              disabled={busy || !validTarget || (typed && (!expected || confirmation !== expected))}
            >
              {t(restoreNew ? 'bk.recreate' : 'common.confirm')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function LocalPassword(field: {
  name: string;
  pattern?: string;
  required?: boolean;
  hint: string;
}) {
  const [password, setPassword] = useState('');
  return <AccountPassword field={field} password={password} onChange={setPassword} />;
}
