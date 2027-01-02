import { useCallback, useEffect, useState } from 'react';
import { Eye, EyeSlash, Package } from '@phosphor-icons/react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { CollapsibleSection } from '@/components/common/form-section';
import { Badge } from '@/components/ui/badge';
import { SearchField } from '@/components/common/search-field';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogPresence,
  DialogTitle,
} from '@/components/ui/dialog';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/hooks/use-i18n';
import { type PollFetcher, usePolling } from '@/hooks/use-polling';
import type { Locale, MessageKey } from '@/lib/i18n';
import { generateStrongPassword, portError } from '@/lib/apps/fields';

interface ComposeTemplate {
  id: string;
  name: string;
  category: string;
  description: string;
  translations?: Partial<Record<Locale, { name?: string; description: string }>>;
  yaml: string;
}

interface Props {
  pending: boolean;
  revision: number;
  onLoadingChange: (loading: boolean) => void;
  onSelect: (name: string, yaml: string) => void;
}

const categories = new Map<string, MessageKey>([
  ['web', 'apps.group.web'],
  ['database', 'apps.group.database'],
  ['cache', 'dk.tpl.cache'],
  ['monitoring', 'nav.monitor'],
  ['storage', 'dk.tpl.storage'],
  ['devops', 'dk.tpl.devops'],
]);

const labels = {
  HOST_PORT: 'dk.tpl.hostPort',
  WEB_PORT: 'dk.tpl.webPort',
  API_PORT: 'dk.tpl.apiPort',
  CONSOLE_PORT: 'dk.tpl.consolePort',
  SSH_PORT: 'dk.tpl.sshPort',
  USER: 'dk.tpl.account',
  DATABASE: 'dk.tpl.database',
  PASSWORD: 'dk.tpl.password',
} as const;
// Use Compose interpolation defaults as the single source of field order and values.
const variable = /\$\{ARMILORE_([A-Z][A-Z0-9_]*):([-?])([^}]*)\}/g;

function TemplateForm({
  template,
  pending,
  onSelect,
  back,
}: Pick<Props, 'pending' | 'onSelect'> & {
  template: ComposeTemplate;
  back: () => void;
}) {
  const { t } = useI18n();
  const [show, setShow] = useState(false);
  const [fields] = useState(() => {
    const definitions = new Map<string, { secret: boolean; initial: string }>();
    for (const [, key, operator, value] of template.yaml.matchAll(variable)) {
      if (definitions.has(key)) continue;
      const secret = operator === '?' || /(?:^|_)(?:PASSWORD|TOKEN|SECRET)$/.test(key);
      definitions.set(key, { secret, initial: secret ? generateStrongPassword(24) : value });
    }
    return definitions;
  });
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(Array.from(fields, ([key, field]) => [key, field.initial])),
  );
  const error = portError(values, t);
  const change = (key: string, value: string) => setValues((prev) => ({ ...prev, [key]: value }));
  const render = (preview: boolean) =>
    template.yaml.replace(variable, (_, key: string) =>
      preview && fields.get(key)?.secret ? '••••••••' : values[key],
    );
  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        if (!pending && !error) onSelect(template.id, render(false));
      }}
    >
      <DialogBody className="space-y-4">
        <p className="text-sm text-muted-foreground">{t('dk.tpl.localOnly')}</p>
        <div className="grid gap-3 sm:grid-cols-2">
          {Array.from(fields, ([key, { secret }]) => {
            const port = key === 'PORT' || key.endsWith('_PORT');
            const label = Object.hasOwn(labels, key)
              ? t(labels[key as keyof typeof labels])
              : key.replaceAll('_', ' ');
            return (
              <div key={key} className={secret ? 'space-y-2 sm:col-span-2' : 'space-y-2'}>
                <div className="flex items-center justify-between">
                  <Label htmlFor={'tpl-' + key}>{label}</Label>
                  {secret && (
                    <button
                      type="button"
                      className="cursor-pointer text-sm text-primary hover:underline"
                      onClick={() => change(key, generateStrongPassword(24))}
                    >
                      {t('apps.generatePassword')}
                    </button>
                  )}
                </div>
                <div className="relative">
                  <Input
                    id={'tpl-' + key}
                    className={secret ? 'pr-10 font-mono' : undefined}
                    type={secret && !show ? 'password' : 'text'}
                    required
                    autoComplete={secret ? 'new-password' : 'off'}
                    onDoubleClick={secret ? (event) => event.currentTarget.select() : undefined}
                    spellCheck={false}
                    inputMode={port ? 'numeric' : undefined}
                    pattern={
                      port
                        ? '[1-9][0-9]{0,4}'
                        : secret
                          ? '[A-Za-z0-9_!@%+=.:\\-]{12,100}'
                          : '[A-Za-z_][A-Za-z0-9_]{2,62}'
                    }
                    title={port ? '1–65535' : t(secret ? 'dk.tpl.passwordHint' : 'dk.tpl.nameHint')}
                    value={values[key]}
                    onChange={(event) => change(key, event.target.value)}
                  />
                  {secret && (
                    <button
                      type="button"
                      aria-label={t('common.showPassword')}
                      onClick={() => setShow(!show)}
                      className="absolute inset-y-0 right-0 grid w-10 cursor-pointer place-items-center text-muted-foreground hover:text-foreground"
                    >
                      {show ? <EyeSlash /> : <Eye />}
                    </button>
                  )}
                </div>
                {secret && (
                  <p className="text-sm text-muted-foreground">{t('dk.tpl.passwordHint')}</p>
                )}
              </div>
            );
          })}
        </div>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <CollapsibleSection title={t('dk.tpl.preview')}>
          <pre className="max-h-60 overflow-auto rounded-md border bg-muted/40 p-3 font-mono text-xs">
            {render(true)}
          </pre>
        </CollapsibleSection>
      </DialogBody>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={back}>
          {t('apps.back')}
        </Button>
        <Button type="submit" disabled={pending || !!error}>
          {t('dk.tpl.editor')}
        </Button>
      </DialogFooter>
    </form>
  );
}

export function ComposeTemplatesTab({ pending, onSelect, revision, onLoadingChange }: Props) {
  const { t, locale } = useI18n();
  const [templates, setTemplates] = useState<ComposeTemplate[]>();
  const [selected, setSelected] = useState<ComposeTemplate>();
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('');
  const load = useCallback(async (read: PollFetcher) => {
    const res = await read<{ templates: ComposeTemplate[] }>('/containers/templates');
    setTemplates(res.templates);
  }, []);
  const { loadError, loading, refresh } = usePolling(load, { pollMs: 0, refreshKey: revision });
  useEffect(() => onLoadingChange(loading), [loading, onLoadingChange]);
  const translation = (item: ComposeTemplate) =>
    item.translations?.[locale] ??
    (locale.startsWith('zh') ? item.translations?.['zh-CN'] : undefined) ??
    item.translations?.en;
  const title = (item: ComposeTemplate) => translation(item)?.name ?? item.name;
  const description = (item: ComposeTemplate) => translation(item)?.description ?? item.description;
  const groups = new Set(templates?.map((item) => item.category));
  const group = groups.has(category) ? category : '';
  const text = query.trim().toLowerCase();
  const visible = templates?.filter(
    (item) =>
      (!group || item.category === group) &&
      [item.id, title(item), description(item)].some((v) => v.toLowerCase().includes(text)),
  );

  return (
    <div className="space-y-4 border-t p-card">
      <div className="flex flex-wrap items-center gap-2">
        <SearchField value={query} onChange={setQuery} label={t('dk.tpl.search')} />
        <NativeSelect
          wrapperClassName="w-fit"
          aria-label={t('apps.selection.category')}
          value={group}
          onChange={(e) => setCategory(e.target.value)}
        >
          <NativeSelectOption value="">{t('common.all')}</NativeSelectOption>
          {[...groups].map((id) => {
            const label = categories.get(id);
            return (
              <NativeSelectOption key={id} value={id}>
                {label ? t(label) : id}
              </NativeSelectOption>
            );
          })}
        </NativeSelect>
      </div>
      {loadError ? (
        <div role="alert" className="flex flex-wrap items-center gap-2">
          <span className="text-sm wrap-anywhere text-destructive">{loadError}</span>
          <Button variant="outline" size="sm" disabled={loading} onClick={refresh}>
            {t('containers.retry')}
          </Button>
        </div>
      ) : !visible ? (
        <p role="status" className="mt-3 text-sm">
          {t('common.loading')}
        </p>
      ) : !visible.length ? (
        <p className="p-8 text-center text-sm text-muted-foreground">
          {t(templates?.length ? 'common.noResults' : 'common.empty')}
        </p>
      ) : (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,20rem),1fr))] gap-3">
          {visible.map((tpl) => {
            const categoryLabel = categories.get(tpl.category);
            return (
              <div
                key={tpl.id}
                className="flex min-w-0 flex-col justify-between gap-3 rounded-lg border bg-card p-3.5"
              >
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2 font-medium">
                      <Package className="size-4 shrink-0 text-primary" />
                      <span className="wrap-anywhere">{title(tpl)}</span>
                    </div>
                    <Badge variant="secondary" className="text-xs">
                      {categoryLabel ? t(categoryLabel) : tpl.category}
                    </Badge>
                  </div>
                  <p className="text-sm wrap-anywhere text-muted-foreground">{description(tpl)}</p>
                </div>
                <div className="flex justify-end">
                  <Button
                    type="button"
                    variant="outline"
                    disabled={pending}
                    aria-label={t('dk.tpl.configure') + ' · ' + title(tpl)}
                    onClick={() => setSelected(tpl)}
                  >
                    {t('dk.tpl.configure')}
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}
      <DialogPresence>
        {selected && (
          <Dialog
            open
            onOpenChange={(show) => {
              if (!show) setSelected(undefined);
            }}
          >
            <DialogContent drawer className="max-w-2xl" aria-describedby={undefined}>
              <DialogHeader>
                <DialogTitle>{title(selected)}</DialogTitle>
              </DialogHeader>
              <TemplateForm
                template={selected}
                pending={pending}
                back={() => setSelected(undefined)}
                onSelect={onSelect}
              />
            </DialogContent>
          </Dialog>
        )}
      </DialogPresence>
    </div>
  );
}
