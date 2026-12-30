import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { useConfirm } from '@/hooks/use-confirm';
import { useI18n } from '@/hooks/use-i18n';
import { errorMessage } from '@/lib/api';
import { manualExtension } from '@/lib/apps/fields';
import type { InstalledAppInstance, ExtensionInventory } from '@/lib/apps/types';
import { queueInstanceAction } from '../use-instance-action';

type Props = {
  target: InstalledAppInstance;
  available: ExtensionInventory;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  onTaskStarted: (id: number, title: string) => void;
};

export function MissingExtensions({ target, available, busy, setBusy, onTaskStarted }: Props) {
  const { t } = useI18n();
  const confirm = useConfirm();
  const [error, setError] = useState('');
  const { version } = target;
  const [checked, setChecked] = useState(() =>
    available
      .filter((item) => !manualExtension(item.manual_on, version))
      .map((item) => item.package),
  );
  const selected = available.filter((item) => checked.includes(item.package));
  const add = target.actions.find(
    (action) =>
      action.id === 'add' &&
      action.fields?.some((f) => f.key === 'extensions' && f.type === 'multiple'),
  );
  if (!add) return null;
  const title = t('apps.installMissing', { version });
  async function install() {
    if (!add || busy || !selected.length) return;
    const extensions = selected.map((item) => item.package);
    setBusy(true);
    setError('');
    try {
      const ok = await confirm({
        title,
        description: [extensions.join(', '), t('apps.extensionScope', { version })].join('\n\n'),
        confirmText: t('apps.native.extInstall'),
      });
      if (!ok) return;
      const { id } = await queueInstanceAction(target.install_id, add.id, {
        extensions: extensions.join(','),
      });
      onTaskStarted(id, title);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <fieldset className="min-w-0 space-y-2 rounded-lg border p-3 text-sm" disabled={busy}>
      <legend className="px-1 font-medium">{title}</legend>
      <div className="flex flex-wrap gap-2">
        {available.map((item) => (
          <label
            key={item.slug}
            className="flex cursor-pointer items-center gap-2 rounded-md border px-2.5 py-1.5 has-checked:border-primary/60 has-checked:bg-primary/5"
            title={item.package}
          >
            <input
              type="checkbox"
              className="size-4 shrink-0 accent-primary"
              checked={checked.includes(item.package)}
              onChange={(e) =>
                setChecked(
                  e.target.checked
                    ? [...checked, item.package]
                    : checked.filter((pkg) => pkg !== item.package),
                )
              }
            />
            {item.name}
            {manualExtension(item.manual_on, version) && (
              <span className="text-xs text-warning">{t('apps.checkExtension', { version })}</span>
            )}
          </label>
        ))}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="min-w-40 flex-1 text-muted-foreground">
          {t('apps.extensionScope', { version })}
        </span>
        <Button
          size="sm"
          type="button"
          variant="outline"
          disabled={busy || !selected.length}
          onClick={() => void install()}
        >
          {t('apps.native.extInstall')} · {selected.length}
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
    </fieldset>
  );
}
