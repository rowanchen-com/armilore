import { useState } from 'react';
import { ArrowLeft, Plus } from '@phosphor-icons/react';
import { toast } from 'sonner';

import { ExtensionSelector } from '@/components/apps/extension-selector';
import { useExtensionPresets } from '@/components/apps/use-extension-presets';
import { AsyncButton } from '@/components/common/async-button';
import { LoadStatus } from '@/components/common/load-status';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useI18n } from '@/hooks/use-i18n';
import { api, ApiRequestError } from '@/lib/api';
import { validExtensionSelection } from '@/lib/apps/extensions';
import { pickLocalized } from '@/lib/apps/fields';
import type { ExtensionCatalog, UserExtensionPreset } from '@/lib/apps/types';

interface Props {
  catalog: ExtensionCatalog;
  onClose: () => void;
}

type Draft = Omit<UserExtensionPreset, 'id'> & { id?: number };

function ExtensionNames({ names }: { names: string[] }) {
  return (
    <div className="flex flex-wrap gap-1">
      {names.map((name) => (
        <Badge
          key={name}
          variant="secondary"
          className="max-w-full font-mono whitespace-normal break-all"
        >
          {name}
        </Badge>
      ))}
    </div>
  );
}

export function ExtensionPresetsDialog({ catalog, onClose }: Props) {
  const { locale, t } = useI18n();
  const { review, error, loading, refresh } = useExtensionPresets();
  const [draft, setDraft] = useState<Draft>();
  const [pending, setPending] = useState(false);
  const atLimit = (review?.length ?? 0) >= 100;
  const name = draft?.name.trim() ?? '';
  const duplicate = review?.some(
    (preset) => preset.id !== draft?.id && preset.name.toLowerCase() === name.toLowerCase(),
  );
  const invalid =
    !draft || !name || duplicate || !validExtensionSelection(draft.extensions, catalog);
  const endpoint = '/runtimes/extension-presets';

  async function mutate(submit: () => Promise<unknown>) {
    if (pending) return;
    setPending(true);
    try {
      await submit();
      setDraft(undefined);
      toast.success(t('common.changesSaved'));
      refresh();
    } catch (error) {
      if (error instanceof ApiRequestError && [404, 409].includes(error.status)) {
        refresh();
        toast.error(t('runtimes.presetConflict'));
      } else throw error;
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent
        drawer
        className="max-w-3xl"
        showCloseButton={!pending}
        aria-describedby={undefined}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            {draft && (
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={t('common.cancel')}
                disabled={pending}
                onClick={() => setDraft(undefined)}
              >
                <ArrowLeft className="size-4" />
              </Button>
            )}
            {t('runtimes.presets')}
            {draft && ' · ' + t(draft.id ? 'common.edit' : 'common.create')}
          </DialogTitle>
        </DialogHeader>
        <DialogBody key={draft ? 'editor' : 'list'} className="space-y-5 text-sm">
          {draft ? (
            <>
              <label className="grid gap-1.5 font-medium">
                {t('runtimes.presetName')}
                <Input
                  autoFocus
                  maxLength={64}
                  value={draft.name}
                  disabled={pending}
                  aria-invalid={!!duplicate}
                  onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                />
                {duplicate && (
                  <span role="alert" className="text-xs text-destructive">
                    {t('runtimes.duplicate')}
                  </span>
                )}
              </label>
              <ExtensionSelector
                catalog={catalog}
                disabled={pending}
                value={draft.extensions}
                onChange={(extensions) => setDraft({ ...draft, extensions })}
              />
            </>
          ) : (
            <>
              <section className="space-y-2">
                <h3 className="font-medium">{t('apps.extensions.required')}</h3>
                <ExtensionNames names={catalog.core} />
              </section>
              <section className="space-y-2">
                <h3 className="font-medium">{t('runtimes.builtIn')}</h3>
                <ul className="divide-y rounded-lg border">
                  {catalog.presets.map((preset) => (
                    <li
                      key={preset.id}
                      className="flex flex-wrap items-center justify-between gap-3 p-3"
                    >
                      <div className="min-w-0 flex-1 basis-64 space-y-1.5">
                        <p className="font-medium wrap-anywhere">
                          {pickLocalized(preset.label, locale, preset.id)}
                        </p>
                        <ExtensionNames names={preset.extensions} />
                      </div>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={!review || atLimit || pending}
                        onClick={() => setDraft({ name: '', extensions: preset.extensions })}
                      >
                        {t('runtimes.usePreset')}
                      </Button>
                    </li>
                  ))}
                </ul>
              </section>
              <section className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="font-medium">
                    {t('runtimes.custom')}
                    {review && (
                      <span className="ml-2 text-xs text-muted-foreground">
                        {review.length} / 100
                      </span>
                    )}
                  </h3>
                  <Button
                    size="sm"
                    disabled={!review || atLimit || pending}
                    onClick={() => setDraft({ name: '', extensions: [] })}
                  >
                    <Plus className="size-3.5" weight="bold" />
                    {t('common.create')}
                  </Button>
                </div>
                {review && (
                  <ul className="divide-y rounded-lg border">
                    {!review.length && (
                      <li className="p-5 text-center text-muted-foreground">{t('common.empty')}</li>
                    )}
                    {review.map((preset) => (
                      <li
                        key={preset.id}
                        className="flex flex-wrap items-center justify-between gap-3 p-3"
                      >
                        <div className="min-w-0 flex-1 basis-64 space-y-1.5">
                          <p className="font-medium wrap-anywhere">{preset.name}</p>
                          <ExtensionNames names={preset.extensions} />
                        </div>
                        <div className="flex gap-2">
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={pending}
                            onClick={() => setDraft(preset)}
                          >
                            {t('common.edit')}
                          </Button>
                          <AsyncButton
                            size="sm"
                            variant="ghost"
                            className="text-destructive hover:text-destructive"
                            disabled={pending}
                            confirm={{
                              title: t('common.delete') + ' · ' + preset.name,
                              destructive: true,
                            }}
                            onClick={() => mutate(() => api.delete(endpoint + '?id=' + preset.id))}
                          >
                            {t('common.delete')}
                          </AsyncButton>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </>
          )}
          <LoadStatus
            ready={!!review}
            error={error ?? ''}
            refreshing={loading}
            onRefresh={refresh}
          />
        </DialogBody>
        <DialogFooter>
          <Button
            variant="outline"
            disabled={pending}
            onClick={() => (draft ? setDraft(undefined) : onClose())}
          >
            {t(draft ? 'common.cancel' : 'common.close')}
          </Button>
          {draft && (
            <AsyncButton
              disabled={pending || invalid || !review || (!draft.id && atLimit)}
              onClick={() =>
                mutate(() =>
                  draft.id
                    ? api.put(endpoint, { ...draft, name })
                    : api.post(endpoint, { name, extensions: draft.extensions }),
                )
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
