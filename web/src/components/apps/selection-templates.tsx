import { useCallback, useState } from 'react';
import { Stack, Trash, PencilSimple } from '@phosphor-icons/react';
import { toast } from 'sonner';
import { AsyncButton } from '@/components/common/async-button';
import { RefreshButton } from '@/components/common/refresh-button';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Dialog,
  DialogHeader,
  DialogDescription,
  DialogContent,
  DialogTitle,
} from '@/components/ui/dialog';
import { useAuth } from '@/hooks/use-auth';
import { useI18n } from '@/hooks/use-i18n';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { api, ApiRequestError } from '@/lib/api';

interface Template {
  id: number;
  revision: number;
  name: string;
  value: string;
}

interface TemplateProps {
  packageId: string;
  fieldKey: string;
  label: string;
  value: string;
  disabled: boolean;
  optionName: (item: string) => string;
  canApply: (items: string[]) => boolean;
  onApply: (items: string[]) => void;
}

export function SelectionTemplates(props: TemplateProps) {
  const { t } = useI18n();
  const { isAdmin } = useAuth();
  const [open, setOpen] = useState(false);
  if (!isAdmin) return null;
  return (
    <>
      <Button
        type="button"
        size="xs"
        variant="outline"
        disabled={props.disabled}
        onClick={() => setOpen(true)}
      >
        <Stack />
        {t('apps.templates')}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        {open && (
          <DialogContent className="max-w-xl">
            <DialogHeader>
              <DialogTitle>
                {props.label} · {t('apps.templates')}
              </DialogTitle>
              <DialogDescription>
                {t('apps.templateScope', { app: props.packageId })}
              </DialogDescription>
            </DialogHeader>
            <Library
              {...props}
              onApply={(items) => {
                props.onApply(items);
                setOpen(false);
              }}
            />
          </DialogContent>
        )}
      </Dialog>
    </>
  );
}

function Library({
  packageId,
  fieldKey,
  value,
  disabled,
  optionName,
  canApply,
  onApply,
}: TemplateProps) {
  const { t } = useI18n();
  const path = `/apps/${encodeURIComponent(packageId)}/selections/${encodeURIComponent(fieldKey)}`;
  const [rows, setRows] = useState<Template[]>();
  const [edit, setEdit] = useState<Template>();
  const [name, setName] = useState('');
  const [replace, setReplace] = useState(false);
  const [pending, setPending] = useState(false);
  const load = useCallback(
    async (read: PollFetcher) => setRows(await read<Template[]>(path)),
    [path],
  );
  const { loading, loadError, refresh } = usePolling(load, { delayMs: 0, pollMs: 0 });
  const locked = disabled || pending || loading || !rows || !!loadError;
  const contents = edit && !replace ? edit.value : value;
  const describe = (items: string[]) => items.map(optionName).join(' · ');
  function start(row?: Template) {
    setEdit(row);
    setName(row?.name ?? '');
    setReplace(false);
  }
  async function mutate(action: () => Promise<unknown>) {
    setPending(true);
    try {
      await action();
      start();
      toast.success(t('common.actionCompleted'));
      refresh();
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 409) {
        refresh();
        throw new Error(t('apps.templateConflict'));
      }
      throw err;
    } finally {
      setPending(false);
    }
  }
  return (
    <div className="space-y-4 text-sm">
      <div className="space-y-2 rounded-lg border bg-muted/25 p-3">
        <p className="font-medium">
          {edit ? t('common.edit') + ' · ' + edit.name : t('apps.saveChoices')}
        </p>
        {contents ? (
          <p className="max-h-24 overflow-auto text-muted-foreground [overflow-wrap:anywhere]">
            {describe(contents.split(','))}
          </p>
        ) : (
          <p className="text-muted-foreground">{t('apps.chooseFirst')}</p>
        )}
        {edit && value && edit.value !== value && (
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              className="size-4 accent-primary"
              checked={replace}
              disabled={locked}
              onChange={(e) => setReplace(e.target.checked)}
            />
            {t('apps.useCurrentChoices')}
          </label>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <Input
            className="min-w-28 flex-1"
            maxLength={64}
            placeholder={t('common.name')}
            aria-label={t('common.name')}
            value={name}
            disabled={locked || !contents}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.preventDefault();
            }}
          />
          {edit && (
            <Button
              size="sm"
              type="button"
              variant="outline"
              disabled={pending}
              onClick={() => start()}
            >
              {t('common.cancel')}
            </Button>
          )}
          <AsyncButton
            type="button"
            size="sm"
            disabled={
              locked ||
              !name.trim() ||
              !contents ||
              (!!edit &&
                ((edit.name === name.trim() && edit.value === contents) ||
                  !rows?.some((row) => row.id === edit.id && row.revision === edit.revision)))
            }
            onClick={() =>
              mutate(() =>
                api.post(path, {
                  name: name.trim(),
                  value: contents,
                  id: edit?.id,
                  revision: edit?.revision,
                }),
              )
            }
          >
            {t('common.save')}
          </AsyncButton>
        </div>
      </div>
      <div>
        <div className="flex items-center justify-between gap-2">
          <span className="font-medium">
            {t('apps.templates')}
            {rows && ' · ' + rows.length}
          </span>
          <RefreshButton loading={loading} onClick={refresh} />
        </div>
        {loadError ? (
          <p role="alert" className="py-3 text-destructive">
            {loadError}
          </p>
        ) : !rows?.length ? (
          <p className="py-4 text-center text-muted-foreground">
            {t(rows ? 'common.empty' : 'common.loading')}
          </p>
        ) : (
          <ul className="max-h-[36vh] divide-y overflow-auto">
            {rows.map((row) => {
              const items = row.value.split(',');
              const usable = canApply(items);
              return (
                <li key={row.id} className="flex flex-wrap items-center gap-2 py-3">
                  <div className="min-w-36 flex-1 [overflow-wrap:anywhere]">
                    <p className="font-medium">{row.name}</p>
                    <p className="text-muted-foreground">{describe(items)}</p>
                    {!usable && (
                      <p className="text-xs text-muted-foreground">
                        {t('apps.templateUnavailable')}
                      </p>
                    )}
                  </div>
                  <div className="flex items-center gap-1">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={locked || !usable}
                      onClick={() => onApply(items)}
                    >
                      {t('apps.applySelection')}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      disabled={locked}
                      aria-label={t('common.edit') + ' ' + row.name}
                      onClick={() => start(row)}
                    >
                      <PencilSimple />
                    </Button>
                    <AsyncButton
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      disabled={locked}
                      aria-label={t('common.delete') + ' ' + row.name}
                      confirm={{
                        title: t('common.delete') + ' · ' + row.name,
                        description: t('apps.deleteTemplateHint'),
                        destructive: true,
                      }}
                      onClick={() =>
                        mutate(() =>
                          api.delete(path + '?id=' + row.id + '&revision=' + row.revision),
                        )
                      }
                    >
                      <Trash />
                    </AsyncButton>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
