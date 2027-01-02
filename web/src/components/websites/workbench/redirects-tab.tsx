import { useId, useState } from 'react';
import { CaretDown, Plus, Trash } from '@phosphor-icons/react';
import { NativeInput } from '@/components/ui/native-input';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Switch } from '@/components/ui/switch';
import { useI18n } from '@/hooks/use-i18n';
import { cn } from '@/lib/utils';
import { newRedirect, ruleKinds, type SiteRedirect } from '../redirects';
import { RedirectInspector } from '../redirect-inspector';
import type { MessageKey } from '@/lib/i18n';

interface Props {
  site: number;
  revision: number;
  domains: string[];
  rules: SiteRedirect[];
  errors: (MessageKey | undefined)[];
  onChange: (next: SiteRedirect[]) => void;
}

const kinds: SiteRedirect['kind'][] = ['domain', 'path', 'directory', '404'];
const codes = [301, 302, 307, 308] as const;

function RuleFields({
  rule,
  domains,
  patch,
}: {
  rule: SiteRedirect;
  domains: string[];
  patch: (change: Partial<SiteRedirect>) => void;
}) {
  const { t } = useI18n();
  const { kind, target } = rule;
  const domain = kind === 'domain';
  const missing = kind === '404';
  const available = [...new Set([...domains, ...rule.domains])];
  return (
    <div className="grid gap-3 border-t p-3 text-sm sm:grid-cols-2">
      <label className="grid min-w-0 gap-1.5">
        {t('redir.kind')}
        <NativeSelect
          value={kind}
          onChange={(e) => {
            const next = newRedirect(e.target.value as SiteRedirect['kind']);
            patch({ ...next, name: rule.name, enabled: rule.enabled, code: rule.code, target });
          }}
        >
          {kinds.map((type) => (
            <NativeSelectOption key={type} value={type}>
              {t(ruleKinds[type])}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </label>
      <label className="grid min-w-0 gap-1.5">
        {t('common.name')}
        <Input
          maxLength={64}
          value={rule.name}
          placeholder={t('redir.nameHint')}
          onChange={(e) => patch({ name: e.target.value })}
        />
      </label>
      {domain ? (
        <fieldset className="min-w-0 sm:col-span-2">
          <legend className="mb-2">{t('redir.hosts')}</legend>
          <div className="flex max-h-32 flex-wrap gap-x-4 gap-y-2 overflow-auto">
            {available.map((host) => {
              const unbound = !domains.includes(host);
              return (
                <label
                  key={host}
                  className={cn(
                    'flex min-w-0 cursor-pointer items-center gap-2',
                    unbound && 'text-destructive',
                  )}
                >
                  <NativeInput
                    type="checkbox"
                    checked={rule.domains.includes(host)}
                    onChange={(e) =>
                      patch({
                        domains: e.currentTarget.checked
                          ? [...rule.domains, host]
                          : rule.domains.filter((s) => s !== host),
                      })
                    }
                  />
                  <span className="wrap-anywhere">
                    {host}
                    {unbound && ' · ' + t('redir.unbound')}
                  </span>
                </label>
              );
            })}
          </div>
        </fieldset>
      ) : (
        !missing && (
          <label className="grid min-w-0 gap-1.5">
            {t('redir.from')}
            <Input
              value={rule.path}
              onChange={(e) => patch({ path: e.target.value })}
              placeholder={kind === 'directory' ? '/docs' : '/old.html'}
              maxLength={512}
              spellCheck={false}
            />
          </label>
        )
      )}
      <label className={cn('grid min-w-0 gap-1.5', (missing || domain) && 'sm:col-span-2')}>
        {t('redir.to')}
        <Input
          value={target}
          onChange={(e) => patch({ target: e.target.value })}
          placeholder={domain ? 'https://example.com' : '/new'}
          maxLength={2048}
          spellCheck={false}
        />
      </label>
      <label className="grid min-w-0 gap-1.5">
        {t('redir.code')}
        <NativeSelect
          value={rule.code}
          onChange={(e) => patch({ code: Number(e.target.value) as SiteRedirect['code'] })}
        >
          {codes.map((code) => (
            <NativeSelectOption value={code} key={code}>
              {code} · {t(`redir.${code}`)}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </label>
      <label className="grid min-w-0 gap-1.5">
        {t('redir.preserve')}
        <NativeSelect
          value={rule.preserve}
          onChange={(e) => patch({ preserve: e.target.value as SiteRedirect['preserve'] })}
        >
          <NativeSelectOption value="none">{t('redir.none')}</NativeSelectOption>
          <NativeSelectOption value="query">{t('redir.query')}</NativeSelectOption>
          <NativeSelectOption value="uri">
            {t(kind === 'directory' ? 'redir.suffix' : 'redir.uri')}
          </NativeSelectOption>
        </NativeSelect>
      </label>
      {missing && (
        <label className="flex items-center gap-2 sm:col-span-2">
          <NativeInput
            type="checkbox"
            checked={rule.intercept}
            onChange={(e) => patch({ intercept: e.currentTarget.checked })}
          />
          {t('redir.intercept')}
        </label>
      )}
    </div>
  );
}

export function RedirectsTab({ site, revision, domains, rules, errors, onChange }: Props) {
  const { t } = useI18n();
  const group = useId();
  const [open, setOpen] = useState<number | null>(null);
  function update(index: number, patch: Partial<SiteRedirect>) {
    onChange(rules.map((rule, i) => (i === index ? { ...rule, ...patch } : rule)));
  }
  return (
    <div className="grid min-w-0 gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="min-w-44 flex-1 text-xs leading-relaxed text-muted-foreground">
          {t('redir.order')}
        </p>
        <Button
          size="sm"
          variant="outline"
          disabled={rules.length >= 64}
          onClick={() => {
            onChange([newRedirect(), ...rules]);
            setOpen(0);
          }}
        >
          <Plus className="size-3.5" weight="bold" />
          {t('redir.add')}
        </Button>
      </div>
      {!rules.length && (
        <p className="rounded-md border border-dashed px-4 py-7 text-center text-sm text-muted-foreground">
          {t('redir.empty')}
        </p>
      )}
      {rules.map((rule, index) => {
        const expanded = open === index;
        const id = group + '-' + index;
        const source =
          rule.kind === 'domain'
            ? rule.domains.join(', ')
            : rule.kind === '404'
              ? '404'
              : rule.path;
        const error = errors[index];
        const title = rule.name || source || t(ruleKinds[rule.kind]);
        return (
          <section
            key={index}
            className={cn(
              'min-w-0 overflow-hidden rounded-lg border transition-colors',
              error && 'border-destructive/60',
            )}
          >
            <div className="flex items-center gap-2 px-3 py-2">
              <button
                type="button"
                className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left text-sm hover:text-primary"
                aria-expanded={expanded}
                aria-controls={expanded ? id : undefined}
                onClick={() => setOpen(expanded ? null : index)}
              >
                <CaretDown
                  className={cn(
                    'size-4 shrink-0 motion-safe:transition-transform',
                    !expanded && '-rotate-90',
                  )}
                />
                <span className="text-xs text-muted-foreground">#{index + 1}</span>
                <Badge variant="outline">{rule.code}</Badge>
                <span className="min-w-0">
                  <span className="block truncate font-medium">
                    {rule.name || t(ruleKinds[rule.kind])}
                  </span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {source || '…'} → {rule.target || '…'}
                  </span>
                </span>
              </button>
              <Switch
                checked={rule.enabled}
                aria-label={t('common.enabled') + ' · ' + title}
                onCheckedChange={(enabled) => update(index, { enabled })}
              />
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={t('common.delete') + ' · ' + title}
                onClick={() => {
                  onChange(rules.filter((_, i) => i !== index));
                  setOpen(open === null || expanded ? null : open > index ? open - 1 : open);
                }}
              >
                <Trash className="size-4" />
              </Button>
            </div>
            {expanded && (
              <div id={id} className="motion-safe:animate-in motion-safe:fade-in">
                <RuleFields rule={rule} domains={domains} patch={(next) => update(index, next)} />
              </div>
            )}
            {error && <p className="px-3 pb-3 text-xs text-destructive">{t(error)}</p>}
          </section>
        );
      })}
      {rules.length > 0 && (
        <RedirectInspector
          site={site}
          revision={revision}
          domains={domains}
          rules={rules}
          invalid={errors.some(Boolean)}
        />
      )}
    </div>
  );
}
