import { lazy, Suspense, useId, useMemo, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { ConfigEditorLoading } from '@/components/common/config-editor-loading';
import { NativeInput } from '@/components/ui/native-input';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Spinner } from '@/components/ui/spinner';
import { Textarea } from '@/components/ui/textarea';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import { formatBytes } from '@/lib/format';
import { templatePath, type ComposeTemplate } from './use-compose-templates';

const ConfigEditor = lazy(() => import('@/components/common/config-editor'));

interface Props {
  saving: boolean;
  onSave: (action: () => Promise<unknown>) => Promise<void>;
  close: () => void;
}

export function ComposeTemplateDialog({
  item,
  preview,
  saving,
  onSave,
  close,
}: Props & { item?: ComposeTemplate; preview: boolean }) {
  const { t } = useI18n();
  const id = useId();
  const [name, setName] = useState(item?.name ?? '');
  const [description, setDescription] = useState(item?.description ?? '');
  const [content, setContent] = useState(item?.content ?? '');
  const [error, setError] = useState('');
  const bytes = useMemo(() => new Blob([content]).size, [content]);
  const invalid =
    Array.from(name.trim()).length > 100
      ? 'dk.tpl.invalidName'
      : Array.from(description).length > 500
        ? 'dk.tpl.invalidDescription'
        : bytes > 256 * 1024
          ? 'dk.tpl.invalidYaml'
          : undefined;
  const disabled = preview || saving || !!invalid || !name.trim() || !content.trim();

  async function save(event: FormEvent) {
    event.preventDefault();
    if (disabled) return;
    setError('');
    const draft = { name: name.trim(), description, content };
    try {
      await onSave(() =>
        item?.id
          ? api.put(templatePath + '/' + item.id, draft, true)
          : api.post(templatePath, draft, true),
      );
      toast.success(t('common.changesSaved'));
    } catch (reason) {
      setError(errorMessage(reason));
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) close();
      }}
    >
      <DialogContent
        drawer
        className="max-w-3xl"
        allowOutsideInteraction={!saving}
        showCloseButton={!saving}
      >
        <DialogHeader>
          <DialogTitle>
            {t(preview ? 'dk.tpl.preview' : item?.id ? 'dk.tpl.edit' : 'dk.tpl.create')}
          </DialogTitle>
          {!preview && <DialogDescription>{t('dk.tpl.hint')}</DialogDescription>}
        </DialogHeader>
        <form className="flex min-h-0 flex-1 flex-col" onSubmit={save}>
          <DialogBody className="space-y-4 text-sm">
            {preview ? (
              <div className="space-y-1 wrap-anywhere">
                <DialogDescription className="font-semibold text-foreground">
                  {item?.name}
                </DialogDescription>
                {item?.description && (
                  <p className="whitespace-pre-wrap text-muted-foreground">{item.description}</p>
                )}
              </div>
            ) : (
              <>
                <Label className="grid gap-2">
                  {t('common.name')}
                  <Input
                    required
                    autoFocus
                    value={name}
                    disabled={saving}
                    onChange={(e) => setName(e.target.value)}
                    aria-invalid={invalid === 'dk.tpl.invalidName'}
                  />
                </Label>
                <Label className="grid gap-2">
                  {t('dk.tpl.description')}
                  <Textarea
                    rows={2}
                    value={description}
                    disabled={saving}
                    onChange={(e) => setDescription(e.target.value)}
                    aria-invalid={invalid === 'dk.tpl.invalidDescription'}
                  />
                </Label>
              </>
            )}
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <Label id={id + '-label'}>compose.yaml</Label>
                <span
                  className={
                    bytes > 256 * 1024
                      ? 'text-xs text-destructive'
                      : 'text-xs text-muted-foreground'
                  }
                >
                  {formatBytes(bytes)} / 256 KiB
                </span>
              </div>
              <Suspense fallback={<ConfigEditorLoading />}>
                <ConfigEditor
                  id={id}
                  className={preview ? 'h-[66dvh]' : undefined}
                  syntax="yaml"
                  initial={item?.content ?? ''}
                  readOnly={preview || saving}
                  onChange={setContent}
                />
              </Suspense>
            </div>
            {(invalid || error) && (
              <p role="alert" className="text-sm wrap-anywhere text-destructive">
                {invalid ? t(invalid) : error}
              </p>
            )}
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={close} disabled={saving}>
              {t(preview ? 'common.close' : 'common.cancel')}
            </Button>
            {!preview && (
              <Button type="submit" disabled={disabled}>
                {saving && <Spinner />}
                {t('common.save')}
              </Button>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function ComposeTemplateImport({ saving, onSave, close }: Props) {
  const { t } = useI18n();
  const [file, setFile] = useState<File>();
  const [overwrite, setOverwrite] = useState(false);
  const [error, setError] = useState('');

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!file || saving) return;
    setError('');
    try {
      await onSave(async () => {
        let templates: unknown;
        try {
          if (/\.ya?ml$/i.test(file.name)) {
            if (file.size <= 256 * 1024)
              templates = [
                {
                  name: file.name.replace(/\.ya?ml$/i, ''),
                  description: '',
                  content: new TextDecoder('utf-8', { fatal: true }).decode(
                    await file.arrayBuffer(),
                  ),
                },
              ];
          } else if (file.size <= 52 * 1024 * 1024) templates = JSON.parse(await file.text());
        } catch {
          // A JSON parser may include unredacted input in its diagnostic.
        }
        if (!Array.isArray(templates) || !templates.length || templates.length > 100)
          throw new Error(
            t(/\.ya?ml$/i.test(file.name) ? 'dk.tpl.invalidYaml' : 'dk.tpl.invalidImport'),
          );
        const counts = await api.post<{ created: number; updated: number; skipped: number }>(
          templatePath + '/import',
          { templates, overwrite },
          true,
        );
        toast.success(t('dk.tpl.imported', counts));
      });
    } catch (reason) {
      setError(errorMessage(reason));
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) close();
      }}
    >
      <DialogContent allowOutsideInteraction={!saving} showCloseButton={!saving}>
        <DialogHeader>
          <DialogTitle>{t('dk.tpl.importTitle')}</DialogTitle>
          <DialogDescription>
            {t('dk.tpl.importHint')} · YAML (.yaml / .yml ≤ 256 KiB)
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit}>
          <Input
            type="file"
            required
            disabled={saving}
            aria-label={t('dk.tpl.importTitle')}
            accept=".json,application/json,.yml,.yaml,application/yaml"
            onChange={(e) => {
              setFile(e.target.files?.[0]);
              setError('');
            }}
          />
          <label className="mt-4 flex items-center gap-2 text-sm">
            <NativeInput
              type="checkbox"
              className="size-4 accent-primary"
              disabled={saving}
              checked={overwrite}
              onChange={(e) => setOverwrite(e.target.checked)}
            />
            {t('dk.tpl.overwrite')}
          </label>
          {error && (
            <p role="alert" className="mt-3 text-sm wrap-anywhere text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={close} disabled={saving}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={saving || !file}>
              {saving && <Spinner />}
              {t('dk.tpl.import')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
