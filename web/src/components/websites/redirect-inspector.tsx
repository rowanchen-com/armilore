import { useState } from 'react';
import { ArrowRight } from '@phosphor-icons/react';
import { AsyncButton } from '@/components/common/async-button';
import { CopyButton } from '@/components/common/copy-button';
import { NativeInput } from '@/components/ui/native-input';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import type { SiteRedirect } from './redirects';

interface Hop {
  rule: number;
  code: number;
  destination: string;
}

interface Report {
  hops: Hop[];
  snippet: string;
}

interface Props {
  site: number;
  revision: number;
  domains: string[];
  rules: SiteRedirect[];
  invalid: boolean;
}

export function RedirectInspector({ site, revision, domains, rules, invalid }: Props) {
  const { t } = useI18n();
  const [host, setHost] = useState(domains[0]);
  const [uri, setUri] = useState('/');
  const [missing, setMissing] = useState(false);
  const [result, setResult] = useState<{ input: string; report?: Report; error?: string }>();
  const fallback = rules.some((r) => r.enabled && r.kind === '404');
  const body = { revision, redirects: rules, host, uri: uri.trim(), missing: fallback && missing };
  const input = JSON.stringify(body);
  const shown = result?.input === input ? result : undefined;
  async function inspect() {
    try {
      const report = await api.post<Report>('/websites/' + site + '/redirects/check', body);
      setResult({ input, report });
    } catch (error) {
      setResult({ input, error: errorMessage(error) });
    }
  }
  return (
    <div className="grid grid-cols-1 gap-2.5 rounded-lg border bg-muted/30 p-3 text-sm">
      <p className="font-medium">{t('redir.inspect')}</p>
      <div className="grid min-w-0 gap-2 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)_auto]">
        <NativeSelect
          value={host}
          aria-label={t('web.domain')}
          onChange={(e) => setHost(e.target.value)}
        >
          {domains.map((domain) => (
            <NativeSelectOption key={domain} value={domain}>
              {domain}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <Input
          className="font-mono"
          value={uri}
          aria-label={t('redir.request')}
          onChange={(e) => setUri(e.target.value)}
          maxLength={4096}
          placeholder="/old/page?a=1"
        />
        <AsyncButton variant="outline" disabled={invalid || !uri.trim()} onClick={inspect}>
          {t('redir.check')}
        </AsyncButton>
      </div>
      {fallback && (
        <label className="flex items-center gap-2">
          <NativeInput
            type="checkbox"
            checked={missing}
            onChange={(e) => setMissing(e.currentTarget.checked)}
          />
          {t('redir.simulate404')}
        </label>
      )}
      <p className="text-xs leading-relaxed text-muted-foreground">{t('redir.scope')}</p>
      {shown?.error && (
        <p role="alert" className="text-destructive wrap-anywhere">
          {shown.error}
        </p>
      )}
      {shown?.report && (
        <div role="status" className="grid grid-cols-1 gap-2 border-t pt-2.5">
          {!shown.report.hops.length
            ? t('redir.noMatch')
            : shown.report.hops.map(({ rule, code, destination }, index) => (
                <div key={index} className="flex flex-wrap items-center gap-2">
                  <span className="text-subtle-foreground">#{rule}</span>
                  <Badge variant="outline">{code}</Badge>
                  <ArrowRight className="size-3.5 text-muted-foreground" />
                  <code className="min-w-32 flex-1 text-xs wrap-anywhere">{destination}</code>
                  <CopyButton text={destination} variant="ghost" size="icon-xs" />
                </div>
              ))}
          {shown.report.snippet && (
            <details className="rounded-md border bg-background px-3">
              <summary className="cursor-pointer py-2 font-medium">
                {t('redir.title')} · Nginx {t('web.preview')}
              </summary>
              <pre className="max-h-60 overflow-auto border-t py-2 text-xs leading-relaxed">
                {shown.report.snippet}
              </pre>
            </details>
          )}
        </div>
      )}
    </div>
  );
}
