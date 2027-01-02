import { FormField, FormSection } from '@/components/common/form-section';
import { PasswordInput } from '@/components/common/password-input';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { DomainRows } from '../domain-rows';
import { SiteTrafficLimits } from '../site-traffic-limits';
import { Plus, Trash } from '@phosphor-icons/react';
import type { RealIpConfig } from '../types';
import { useI18n } from '@/hooks/use-i18n';
import type { WorkbenchForm } from './use-workbench-form';

// https://www.cloudflare.com/ips-v4 and https://www.cloudflare.com/ips-v6
const cloudflare = [
  '173.245.48.0/20',
  '103.21.244.0/22',
  '103.22.200.0/22',
  '103.31.4.0/22',
  '141.101.64.0/18',
  '108.162.192.0/18',
  '190.93.240.0/20',
  '188.114.96.0/20',
  '197.234.240.0/22',
  '198.41.128.0/17',
  '162.158.0.0/15',
  '104.16.0.0/13',
  '104.24.0.0/14',
  '172.64.0.0/13',
  '131.0.72.0/22',
  '2400:cb00::/32',
  '2606:4700::/32',
  '2803:f800::/32',
  '2405:b500::/32',
  '2405:8100::/32',
  '2a06:98c0::/29',
  '2c0f:f248::/32',
];
export function SecurityTab({
  advanced,
  change,
  securityId,
  corsOn,
  setCorsOn,
  corsOrigins,
  setCorsOrigins,
  corsMethods,
  setCorsMethods,
  corsHeaders,
  setCorsHeaders,
  corsCredentials,
  setCorsCredentials,
  corsPreflight,
  setCorsPreflight,
  realIpOn,
  setRealIpOn,
  realIpTrusted,
  setRealIpTrusted,
  realIpHeader,
  setRealIpHeader,
  realIpCustomHeader,
  setRealIpCustomHeader,
  realIpRecursive,
  setRealIpRecursive,
  hotlinkOn,
  setHotlinkOn,
  extensions,
  setExtensions,
  hotlinkAllowEmpty,
  setHotlinkAllowEmpty,
  hotlinkDomains,
  setHotlinkDomains,
  referers,
  authOn,
  setAuthOn,
  authPath,
  setAuthPath,
  authRealm,
  setAuthRealm,
  authUser,
  setAuthUser,
  authPass,
  setAuthPass,
  authConfigured,
  ipMode,
  setIpMode,
  ipEntries,
  setIpEntries,
  limits,
  setLimits,
  headers,
  setHeaders,
}: WorkbenchForm['security']) {
  const { t } = useI18n();
  return (
    <div className="space-y-4">
      <FormSection
        title={t('wb.cors')}
        extra={
          <Switch
            aria-label={t('wb.corsEnabled')}
            checked={corsOn}
            onCheckedChange={(enabled) => {
              setCorsOn(enabled);
              if (enabled && !corsOrigins && !corsCredentials) {
                setCorsOrigins('*');
                setCorsMethods('GET,POST,OPTIONS,PUT,DELETE');
              }
            }}
          />
        }
      >
        {corsOn && (
          <div className="mt-4 space-y-3">
            <FormField
              label={t('wb.corsOrigins')}
              htmlFor={securityId + '-corsOrigins'}
              hint={t('wb.corsHint')}
            >
              <Textarea
                id={securityId + '-corsOrigins'}
                value={corsOrigins}
                rows={2}
                placeholder="*"
                onChange={(e) => setCorsOrigins(e.target.value)}
              />
            </FormField>
            <FormField label="Access-Control-Expose-Headers">
              <Input value={advanced.expose} onChange={(e) => change({ expose: e.target.value })} />
            </FormField>
            <FormField label="Access-Control-Max-Age">
              <Input
                type="number"
                min={0}
                max={31536000}
                value={advanced.maxAge}
                onChange={(e) => change({ maxAge: Number(e.target.value) })}
              />
            </FormField>
            <FormField label={t('wb.corsMethods')} htmlFor={securityId + '-corsMethods'}>
              <Input
                id={securityId + '-corsMethods'}
                value={corsMethods}
                placeholder="GET,POST,OPTIONS,PUT,DELETE"
                onChange={(e) => setCorsMethods(e.target.value)}
              />
            </FormField>
            <FormField label={t('wb.corsHeaders')} htmlFor={securityId + '-corsHeaders'}>
              <Input
                id={securityId + '-corsHeaders'}
                value={corsHeaders}
                placeholder="Content-Type, Authorization"
                onChange={(e) => setCorsHeaders(e.target.value)}
              />
            </FormField>
            <div className="grid gap-2 sm:grid-cols-2">
              <label className="flex h-control cursor-pointer items-center justify-between gap-3 rounded-md border border-border/80 bg-card px-3.5 text-sm select-none">
                <span>{t('wb.corsCredentials')}</span>
                <Switch checked={corsCredentials} onCheckedChange={setCorsCredentials} />
              </label>
              <label className="flex h-control cursor-pointer items-center justify-between gap-3 rounded-md border border-border/80 bg-card px-3.5 text-sm select-none">
                <span>{t('wb.corsPreflight')}</span>
                <Switch checked={corsPreflight} onCheckedChange={setCorsPreflight} />
              </label>
            </div>
          </div>
        )}
      </FormSection>
      <FormSection
        title={t('wb.realIp')}
        extra={
          <Switch
            aria-label={t('wb.realIpEnabled')}
            checked={realIpOn}
            onCheckedChange={(enabled) => {
              setRealIpOn(enabled);
              if (enabled && !realIpTrusted.trim()) setRealIpTrusted('127.0.0.1');
            }}
          />
        }
      >
        {realIpOn && (
          <div className="mt-4 space-y-3">
            <FormField
              label={t('wb.realIpTrusted')}
              htmlFor={securityId + '-realIpTrusted'}
              hint={t('wb.realIpHint')}
            >
              <Textarea
                id={securityId + '-realIpTrusted'}
                rows={3}
                className="font-mono text-xs"
                value={realIpTrusted}
                placeholder={'127.0.0.1\n10.0.0.0/8'}
                onChange={(e) => setRealIpTrusted(e.target.value)}
              />
            </FormField>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                type="button"
                size="sm"
                onClick={() => {
                  setRealIpTrusted(cloudflare.join('\n'));
                  setRealIpHeader('CF-Connecting-IP');
                }}
              >
                Cloudflare IPv4 + IPv6
              </Button>
              <Button
                variant="outline"
                type="button"
                size="sm"
                onClick={() => {
                  setRealIpTrusted('10.0.0.0/8\n172.16.0.0/12\n192.168.0.0/16');
                  setRealIpHeader('X-Forwarded-For');
                }}
              >
                RFC 1918
              </Button>
            </div>
            <FormField label={t('wb.realIpHeader')} htmlFor={securityId + '-realIpHeader'}>
              <NativeSelect
                id={securityId + '-realIpHeader'}
                value={realIpHeader}
                onChange={(e) => setRealIpHeader(e.target.value as RealIpConfig['header'])}
              >
                <NativeSelectOption value="X-Real-IP">X-Real-IP</NativeSelectOption>
                <NativeSelectOption value="X-Forwarded-For">X-Forwarded-For</NativeSelectOption>
                <NativeSelectOption value="CF-Connecting-IP">CF-Connecting-IP</NativeSelectOption>
                <NativeSelectOption value="custom">{t('wb.realIpCustom')}</NativeSelectOption>
              </NativeSelect>
            </FormField>
            {realIpHeader === 'custom' && (
              <FormField
                label={t('wb.realIpCustomHeader')}
                htmlFor={securityId + '-realIpCustomHeader'}
              >
                <Input
                  id={securityId + '-realIpCustomHeader'}
                  value={realIpCustomHeader}
                  placeholder="X-Client-IP"
                  onChange={(e) => setRealIpCustomHeader(e.target.value)}
                />
              </FormField>
            )}
            <label className="flex h-control cursor-pointer items-center justify-between gap-3 rounded-md border border-border/80 bg-card px-3.5 text-sm select-none">
              <span>{t('wb.realIpRecursive')}</span>
              <Switch checked={realIpRecursive} onCheckedChange={setRealIpRecursive} />
            </label>
          </div>
        )}
      </FormSection>

      <FormSection
        title={t('wb.hotlink')}
        extra={
          <Switch aria-label={t('wb.hotlink')} checked={hotlinkOn} onCheckedChange={setHotlinkOn} />
        }
      >
        {hotlinkOn && (
          <div className="space-y-3 border-t border-border/70 pt-3">
            <DomainRows
              label={t('redir.domain')}
              values={hotlinkDomains}
              issues={referers.issues}
              onChange={setHotlinkDomains}
              limit={64}
            />
            <FormField label={t('wb.extensions')}>
              <Input
                value={extensions}
                onChange={(e) => setExtensions(e.target.value)}
                placeholder="gif, jpg, jpeg, png, bmp, webp, svg, ico, mp4, flv"
                className="font-mono"
              />
            </FormField>
            <label className="flex cursor-pointer items-center gap-2 text-sm font-medium select-none">
              <Switch checked={hotlinkAllowEmpty} onCheckedChange={setHotlinkAllowEmpty} />
              {t('wb.hotlinkAllowEmpty')}
            </label>
            <FormField label={t('wb.rejectCode')}>
              <NativeSelect
                value={String(advanced.reject)}
                onChange={(e) => change({ reject: Number(e.target.value) })}
              >
                <NativeSelectOption value="403">403</NativeSelectOption>
                <NativeSelectOption value="404">404</NativeSelectOption>
              </NativeSelect>
            </FormField>
            <label className="flex items-center gap-2">
              <Switch checked={advanced.skip} onCheckedChange={(skip) => change({ skip })} />
              {t('wb.skipLog')}
            </label>
          </div>
        )}
      </FormSection>

      <FormSection
        title={
          <span className="inline-flex items-center gap-2">
            {t('wb.basicAuth')}
            {authConfigured && <Badge variant="secondary">{t('wb.authConfigured')}</Badge>}
          </span>
        }
        extra={
          <Switch aria-label={t('wb.basicAuth')} checked={authOn} onCheckedChange={setAuthOn} />
        }
      >
        {authOn && (
          <div className="grid grid-cols-1 gap-3 border-t border-border/70 pt-3 sm:grid-cols-2">
            <FormField label={t('sysx.authPath')}>
              <Input
                className="font-mono"
                placeholder="/"
                value={authPath}
                onChange={(e) => setAuthPath(e.target.value)}
              />
            </FormField>
            <FormField label={t('wb.authRealm')}>
              <Input
                value={authRealm}
                onChange={(e) => setAuthRealm(e.target.value)}
                placeholder="Restricted"
              />
            </FormField>
            <FormField label={t('wb.authUser')}>
              <Input
                autoComplete="username"
                value={authUser}
                onChange={(e) => setAuthUser(e.target.value)}
                placeholder="admin"
                className="font-mono"
              />
            </FormField>
            <FormField label={t('wb.authPassword')}>
              <PasswordInput
                autoComplete="new-password"
                value={authPass}
                onChange={(e) => setAuthPass(e.target.value)}
                placeholder={t('wb.authPassword')}
              />
            </FormField>
          </div>
        )}
      </FormSection>

      <FormSection
        title={t('wb.ipFilter')}
        extra={
          <NativeSelect
            aria-label={t('wb.ipFilter')}
            wrapperClassName="w-48"
            value={ipMode}
            onChange={(e) => setIpMode(e.target.value as 'none' | 'allow' | 'deny')}
          >
            <NativeSelectOption value="none">{t('wb.ipFilterOff')}</NativeSelectOption>
            <NativeSelectOption value="allow">{t('wb.ipFilterAllow')}</NativeSelectOption>
            <NativeSelectOption value="deny">{t('wb.ipFilterDeny')}</NativeSelectOption>
          </NativeSelect>
        }
      >
        {ipMode !== 'none' && (
          <Textarea
            rows={3}
            className="font-mono text-xs"
            value={ipEntries}
            onChange={(e) => setIpEntries(e.target.value)}
            placeholder="10.0.0.0/8&#10;192.168.1.5"
          />
        )}
      </FormSection>

      <SiteTrafficLimits value={limits} onChange={setLimits} />

      <FormSection
        title={t('wb.customHeaders')}
        extra={
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() =>
              setHeaders((prev) => [...prev, { name: 'X-Frame-Options', value: 'SAMEORIGIN' }])
            }
          >
            <Plus weight="bold" className="size-3.5" />
            {t('wb.addHeader')}
          </Button>
        }
      >
        {headers.length > 0 && (
          <div className="space-y-2">
            {headers.map((h, idx) => (
              <div key={idx} className="grid grid-cols-12 items-center gap-2">
                <Input
                  className="col-span-5 font-mono"
                  aria-label={t('wb.headerName')}
                  placeholder={t('wb.headerName')}
                  value={h.name}
                  onChange={(e) =>
                    setHeaders((prev) =>
                      prev.map((r, i) => (i === idx ? { ...r, name: e.target.value } : r)),
                    )
                  }
                />
                <Input
                  className="col-span-6 font-mono"
                  aria-label={t('wb.headerValue')}
                  placeholder={t('wb.headerValue')}
                  value={h.value}
                  onChange={(e) =>
                    setHeaders((prev) =>
                      prev.map((r, i) => (i === idx ? { ...r, value: e.target.value } : r)),
                    )
                  }
                />
                <div className="col-span-1 flex justify-end">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={t('common.delete')}
                    title={t('common.delete')}
                    onClick={() => setHeaders((prev) => prev.filter((_, i) => i !== idx))}
                  >
                    <Trash className="text-destructive" />
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </FormSection>
    </div>
  );
}
