import { useState } from 'react';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Textarea } from '@/components/ui/textarea';
import { FormField, FormSection } from '@/components/common/form-section';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { SiteProxyField } from '../site-proxy-field';
import { validUpstream } from '../site-validation';
import { Plus, Trash } from '@phosphor-icons/react';
import type { CustomHeader, ProxyRule } from '../types';
import { useI18n } from '@/hooks/use-i18n';
import type { WorkbenchForm } from './use-workbench-form';

export function ProxyTab({
  groups,
  site,
  spec,
  upstream,
  setUpstream,
  proxyRules,
  setProxyRules,
}: WorkbenchForm['proxy']) {
  const { t } = useI18n();
  return (
    <div className="space-y-4">
      {site.site_type === 'proxy' && (
        <FormSection>
          <SiteProxyField
            value={upstream}
            onChange={setUpstream}
            editing={site}
            fromContainer={false}
            invalid={!validUpstream(upstream.trim())}
          />
          {spec.project && upstream.trim() !== spec.proxy_pass && (
            <p className="text-xs text-muted-foreground">
              {t('project.detach', { name: spec.project.name })}
            </p>
          )}
        </FormSection>
      )}
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-foreground">{t('wb.proxyRules')}</h3>
        <Button
          size="sm"
          variant="outline"
          onClick={() =>
            setProxyRules((prev) => [
              ...prev,
              {
                path: '/api/',
                upstream: 'http://127.0.0.1:8080',
                host_header: '$host',
                websocket: true,
                cache_seconds: 0,
              },
            ])
          }
        >
          <Plus weight="bold" className="size-3.5" />
          {t('wb.addProxyRule')}
        </Button>
      </div>
      {proxyRules.length === 0 ? (
        <p className="rounded-lg border border-dashed py-8 text-center text-sm text-muted-foreground">
          {t('wb.noProxyRules')}
        </p>
      ) : (
        proxyRules.map((rule, idx) => {
          const patch = (fields: Partial<ProxyRule>) =>
            setProxyRules((prev) => prev.map((r, i) => (i === idx ? { ...r, ...fields } : r)));
          return (
            <FormSection key={idx} className="space-y-3">
              {groups.length > 0 && (
                <FormField label={t('wb.upstreams')}>
                  <NativeSelect
                    value={rule.group || ''}
                    onChange={(e) => {
                      const group = e.target.value;
                      patch({ group, upstream: group ? 'http://' + group : '', sni: '' });
                    }}
                  >
                    <NativeSelectOption value="">{t('web.upstream')}</NativeSelectOption>
                    {groups
                      .filter((g) => g.name)
                      .map((g, i) => (
                        <NativeSelectOption key={i} value={g.name}>
                          {g.name}
                        </NativeSelectOption>
                      ))}
                  </NativeSelect>
                </FormField>
              )}
              <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-12">
                <FormField label={t('sysx.authPath')} className="sm:col-span-3">
                  <Input
                    className="font-mono"
                    placeholder="/api/"
                    value={rule.path}
                    onChange={(e) =>
                      setProxyRules((prev) =>
                        prev.map((r, i) => (i === idx ? { ...r, path: e.target.value } : r)),
                      )
                    }
                  />
                </FormField>
                <FormField label={t('web.upstream')} className="sm:col-span-5">
                  <Input
                    className="font-mono"
                    placeholder="http://127.0.0.1:8080"
                    value={rule.upstream}
                    readOnly={!!rule.group}
                    onChange={(e) =>
                      setProxyRules((prev) =>
                        prev.map((r, i) => (i === idx ? { ...r, upstream: e.target.value } : r)),
                      )
                    }
                  />
                </FormField>
                <FormField label={t('wb.hostHeader')} className="sm:col-span-3">
                  <Input
                    className="font-mono"
                    placeholder="$host"
                    value={rule.host_header || ''}
                    onChange={(e) =>
                      setProxyRules((prev) =>
                        prev.map((r, i) => (i === idx ? { ...r, host_header: e.target.value } : r)),
                      )
                    }
                  />
                </FormField>
                <div className="flex justify-end sm:col-span-1">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={t('common.delete')}
                    title={t('common.delete')}
                    onClick={() => setProxyRules((prev) => prev.filter((_, i) => i !== idx))}
                  >
                    <Trash className="text-destructive" />
                  </Button>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-5 border-t border-border/70 pt-3 text-sm">
                <label className="flex cursor-pointer items-center gap-2 font-medium select-none">
                  <Switch
                    checked={Boolean(rule.websocket)}
                    onCheckedChange={(v) =>
                      setProxyRules((prev) =>
                        prev.map((r, i) => (i === idx ? { ...r, websocket: v } : r)),
                      )
                    }
                  />
                  {t('wb.websocket')}
                </label>
                <div className="flex items-center gap-2">
                  <span className="text-xs font-medium text-muted-foreground">
                    {t('wb.cacheSeconds')}
                  </span>
                  <Input
                    type="number"
                    min={0}
                    max={2592000}
                    className="h-8 w-24 font-mono tabular-nums"
                    value={rule.cache_seconds ?? 0}
                    onChange={(e) =>
                      setProxyRules((prev) =>
                        prev.map((r, i) =>
                          i === idx ? { ...r, cache_seconds: Number(e.target.value) || 0 } : r,
                        ),
                      )
                    }
                  />
                </div>
                <FormField label={t('web.proxyCacheTime')}>
                  <Input
                    type="number"
                    className="w-28 font-mono"
                    min={0}
                    max={2592000}
                    value={rule.proxy_cache_seconds ?? 0}
                    onChange={(event) =>
                      setProxyRules((prev) =>
                        prev.map((r, i) =>
                          i === idx ? { ...r, proxy_cache_seconds: Number(event.target.value) } : r,
                        ),
                      )
                    }
                  />
                </FormField>
              </div>
              {!!rule.proxy_cache_seconds && (
                <p className="text-xs text-muted-foreground">{t('web.proxyCacheHint')}</p>
              )}
              <div className="flex flex-wrap gap-3 items-end">
                {rule.group && (
                  <label className="inline-flex items-center gap-2 text-sm">
                    <Switch
                      checked={rule.upstream.startsWith('https://')}
                      onCheckedChange={(v) =>
                        patch({ upstream: (v ? 'https://' : 'http://') + rule.group, sni: '' })
                      }
                    />
                    HTTPS
                  </label>
                )}
                {rule.upstream.startsWith('https://') && (
                  <FormField className="flex-1" label="SNI">
                    <Input
                      value={rule.sni ?? ''}
                      onChange={(e) => patch({ sni: e.target.value })}
                    />
                  </FormField>
                )}
                {!!rule.proxy_cache_seconds && (
                  <>
                    <FormField className="flex-1" label="proxy_cache_key">
                      <NativeSelect
                        value={rule.cache_key || 'uri'}
                        onChange={(e) => patch({ cache_key: e.target.value })}
                      >
                        <NativeSelectOption value="uri">Host + URI</NativeSelectOption>
                        <NativeSelectOption value="language">
                          Host + URI + Accept-Language
                        </NativeSelectOption>
                        <NativeSelectOption value="device">
                          Host + URI + User-Agent
                        </NativeSelectOption>
                      </NativeSelect>
                    </FormField>
                    <Button variant="outline" onClick={() => patch({ cache_epoch: Date.now() })}>
                      {t('pageCache.refresh')}
                    </Button>
                  </>
                )}
              </div>
              <ProxyRequestHeaders
                title={t('wb.customHeaders')}
                value={rule.response_headers ?? []}
                onChange={(items) => patch({ response_headers: items })}
              />
              <ProxyRequestHeaders
                title="sub_filter"
                replace
                value={(rule.substitutions ?? []).map((r) => ({ name: r.from, value: r.to }))}
                onChange={(items) =>
                  patch({ substitutions: items.map((r) => ({ from: r.name, to: r.value })) })
                }
              />
              <ProxyRequestHeaders
                title={t('web.requestHeaders')}
                value={rule.request_headers ?? []}
                onChange={(items) =>
                  setProxyRules((prev) =>
                    prev.map((r, i) => (i === idx ? { ...r, request_headers: items } : r)),
                  )
                }
              />
              <RuleEditor rule={rule} onSave={patch} />
            </FormSection>
          );
        })
      )}
    </div>
  );
}

function RuleEditor({ rule, onSave }: { rule: ProxyRule; onSave: (value: ProxyRule) => void }) {
  const { t } = useI18n();
  const [source, setSource] = useState<string>();
  let parsed: ProxyRule | undefined;
  if (source) {
    try {
      const obj = JSON.parse(source);
      if (
        obj &&
        typeof obj.path === 'string' &&
        typeof obj.upstream === 'string' &&
        ['request_headers', 'response_headers', 'substitutions'].every(
          (k) =>
            obj[k] === undefined ||
            (Array.isArray(obj[k]) &&
              obj[k].every(
                (v: unknown) =>
                  v &&
                  typeof v === 'object' &&
                  (k === 'substitutions' ? ['from', 'to'] : ['name', 'value']).every(
                    (p) => typeof Reflect.get(v, p) === 'string',
                  ),
              )),
        ) &&
        Object.values(obj).every((v) => typeof v !== 'object' || Array.isArray(v))
      )
        parsed = obj;
    } catch {
      /* wait for a complete JSON document */
    }
  }
  return (
    <details className="space-y-2 border-t pt-2 text-sm">
      <summary className="cursor-pointer">{t('wb.proxyRules')} · JSON</summary>
      <Textarea
        className="font-mono"
        rows={10}
        spellCheck={false}
        aria-label={t('wb.proxyRules')}
        value={source ?? JSON.stringify(rule, null, 2)}
        onChange={(e) => setSource(e.target.value)}
        aria-invalid={source !== undefined && !parsed}
      />
      {source !== undefined && (
        <div className="flex items-center gap-2">
          <Button
            type="button"
            size="sm"
            disabled={!parsed}
            onClick={() => {
              if (parsed) {
                onSave(parsed);
                setSource(undefined);
              }
            }}
          >
            {t('web.apply')}
          </Button>
          <Button size="sm" variant="ghost" type="button" onClick={() => setSource(undefined)}>
            {t('common.cancel')}
          </Button>
        </div>
      )}
    </details>
  );
}
function ProxyRequestHeaders({
  title,
  replace = false,
  value,
  onChange,
}: {
  title: string;
  replace?: boolean;
  value: CustomHeader[];
  onChange: (items: CustomHeader[]) => void;
}) {
  const { t } = useI18n();
  const update = (index: number, patch: Partial<CustomHeader>) =>
    onChange(value.map((header, i) => (i === index ? { ...header, ...patch } : header)));
  return (
    <div className="space-y-2 border-t pt-2">
      <div className="flex items-center justify-between text-sm">
        {title}
        <Button
          variant="outline"
          size="sm"
          disabled={value.length >= (replace ? 16 : 32)}
          onClick={() => onChange([...value, { name: '', value: '' }])}
        >
          <Plus />
          {t(replace ? 'common.create' : 'wb.addHeader')}
        </Button>
      </div>
      {value.map((item, index) => (
        <div key={index} className="flex items-center gap-2">
          <Input
            aria-label={t('wb.headerName')}
            placeholder={replace ? t('wb.from') : t('wb.headerName')}
            value={item.name}
            onChange={(e) => update(index, { name: e.target.value })}
          />
          <Input
            aria-label={t('wb.headerValue')}
            placeholder={replace ? t('wb.to') : t('wb.headerValue')}
            value={item.value}
            onChange={(e) => update(index, { value: e.target.value })}
          />
          <Button
            variant="ghost"
            size="icon"
            aria-label={t('common.delete')}
            onClick={() => onChange(value.filter((_, i) => i !== index))}
          >
            <Trash />
          </Button>
        </div>
      ))}
    </div>
  );
}
