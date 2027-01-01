import { useCallback, useState } from 'react';
import { Eye, EyeSlash, Package } from '@phosphor-icons/react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { CollapsibleSection } from '@/components/common/form-section';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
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
  writable: boolean;
  onClose: () => void;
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
  writable,
  onSelect,
  back,
}: Pick<Props, 'writable' | 'onSelect'> & {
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
      className="mt-4 space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (writable && !error) onSelect(template.id, render(false));
      }}
    >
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
      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="outline" onClick={back}>
          {t('apps.back')}
        </Button>
        <Button type="submit" disabled={!writable || !!error}>
          {t('dk.tpl.editor')}
        </Button>
      </div>
    </form>
  );
}

function TemplateChooser({ writable, onSelect }: Pick<Props, 'writable' | 'onSelect'>) {
  const { t, locale } = useI18n();
  const [templates, setTemplates] = useState<ComposeTemplate[]>();
  const [selected, setSelected] = useState<ComposeTemplate>();
  const load = useCallback(async (read: PollFetcher) => {
    const res = await read<{ templates: ComposeTemplate[] }>('/containers/templates');
    setTemplates(res.templates);
  }, []);
  const { loadError, loading, refresh } = usePolling(load, { pollMs: 0, delayMs: 0 });
  const translation = (item: ComposeTemplate) =>
    item.translations?.[locale] ??
    (locale.startsWith('zh') ? item.translations?.['zh-CN'] : undefined) ??
    item.translations?.en;
  const title = (item: ComposeTemplate) => translation(item)?.name ?? item.name;

  return (
    <>
      <DialogHeader>
        <DialogTitle>{selected ? title(selected) : t('dk.templates')}</DialogTitle>
      </DialogHeader>
      {selected ? (
        <TemplateForm
          template={selected}
          writable={writable}
          back={() => setSelected(undefined)}
          onSelect={onSelect}
        />
      ) : loadError ? (
        <div role="alert" className="flex flex-wrap items-center gap-2">
          <span className="text-sm wrap-anywhere text-destructive">{loadError}</span>
          <Button variant="outline" size="sm" disabled={loading} onClick={refresh}>
            {t('containers.retry')}
          </Button>
        </div>
      ) : !templates ? (
        <p role="status" className="mt-3 text-sm">
          {t('common.loading')}
        </p>
      ) : !templates.length ? (
        <p className="mt-3 text-sm text-muted-foreground">{t('common.empty')}</p>
      ) : (
        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
          {templates.map((tpl) => {
            const category = categories.get(tpl.category);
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
                      {category ? t(category) : tpl.category}
                    </Badge>
                  </div>
                  <p className="text-sm wrap-anywhere text-muted-foreground">
                    {translation(tpl)?.description ?? tpl.description}
                  </p>
                </div>
                <div className="flex justify-end">
                  <Button
                    type="button"
                    variant="outline"
                    disabled={!writable}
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
    </>
  );
}

export function ComposeTemplatesDialog({ writable, onClose, onSelect }: Props) {
  return (
    <Dialog
      open
      onOpenChange={(show) => {
        if (!show) onClose();
      }}
    >
      <DialogContent className="max-h-[85vh] max-w-3xl overflow-y-auto">
        <TemplateChooser writable={writable} onSelect={onSelect} />
      </DialogContent>
    </Dialog>
  );
}
