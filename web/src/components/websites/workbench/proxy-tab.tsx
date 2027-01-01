import { FormField, FormSection } from '@/components/common/form-section';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { SiteProxyField } from '../site-proxy-field';
import { validUpstream } from '../site-validation';
import { Plus, Trash } from '@phosphor-icons/react';
import type { CustomHeader } from '../types';
import { useI18n } from '@/hooks/use-i18n';
import type { WorkbenchForm } from './use-workbench-form';

export function ProxyTab({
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
        proxyRules.map((rule, idx) => (
          <FormSection key={idx} className="space-y-3">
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
            <ProxyRequestHeaders
              value={rule.request_headers ?? []}
              onChange={(items) =>
                setProxyRules((prev) =>
                  prev.map((r, i) => (i === idx ? { ...r, request_headers: items } : r)),
                )
              }
            />
          </FormSection>
        ))
      )}
    </div>
  );
}

function ProxyRequestHeaders({
  value,
  onChange,
}: {
  value: CustomHeader[];
  onChange: (items: CustomHeader[]) => void;
}) {
  const { t } = useI18n();
  const update = (index: number, patch: Partial<CustomHeader>) =>
    onChange(value.map((header, i) => (i === index ? { ...header, ...patch } : header)));
  return (
    <div className="space-y-2 border-t pt-2">
      <div className="flex items-center justify-between text-sm">
        {t('web.requestHeaders')}
        <Button
          variant="outline"
          size="sm"
          disabled={value.length >= 32}
          onClick={() => onChange([...value, { name: '', value: '' }])}
        >
          <Plus />
          {t('wb.addHeader')}
        </Button>
      </div>
      {value.map((item, index) => (
        <div key={index} className="flex items-center gap-2">
          <Input
            aria-label={t('wb.headerName')}
            placeholder={t('wb.headerName')}
            value={item.name}
            onChange={(e) => update(index, { name: e.target.value })}
          />
          <Input
            aria-label={t('wb.headerValue')}
            placeholder={t('wb.headerValue')}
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
