import { useState } from 'react';
import { ArrowDown, ArrowUp, Eye, EyeSlash, Plus, Trash } from '@phosphor-icons/react';
import { NativeInput } from '@/components/ui/native-input';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/hooks/use-i18n';
import { emptyCall, requestMethods, type HttpCall } from '@/lib/schedules/jobs';

type Props = { calls: HttpCall[]; onChange: (calls: HttpCall[]) => void };

export function HttpRequests({ calls, onChange }: Props) {
  const { t } = useI18n();
  const [visible, setVisible] = useState<number>();
  function move(index: number, delta: number) {
    const next = [...calls];
    const [item] = next.splice(index, 1);
    next.splice(index + delta, 0, item);
    setVisible(undefined);
    onChange(next);
  }
  return (
    <section className="space-y-2 text-sm">
      <p className="text-xs leading-relaxed text-muted-foreground">{t('jobs.httpHint')}</p>
      {calls.map((call, index) => {
        const read = call.method === 'GET' || call.method === 'HEAD';
        const update = (values: Partial<HttpCall>) =>
          onChange(calls.map((old, i) => (i === index ? { ...old, ...values } : old)));
        const show = visible === index;
        const contentType = call.headers.findIndex(
          (item) => item.name.toLowerCase() === 'content-type',
        );
        const media = call.headers[contentType]?.value.split(';')[0]?.trim().toLowerCase();
        const header = (i: number, change: Partial<HttpCall['headers'][number]>) =>
          update({
            headers: call.headers.map((item, j) => (i === j ? { ...item, ...change } : item)),
          });
        return (
          <fieldset key={index} className="min-w-0 space-y-3 rounded-lg border p-3">
            <div className="flex items-center gap-1">
              <strong className="mr-auto tabular-nums">
                {t('jobs.http')} · {index + 1}
              </strong>
              {calls.length > 1 && (
                <>
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    title={t('common.moveUp')}
                    aria-label={t('common.moveUp')}
                    onClick={() => move(index, -1)}
                    disabled={index === 0}
                  >
                    <ArrowUp />
                  </Button>
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    title={t('common.moveDown')}
                    aria-label={t('common.moveDown')}
                    onClick={() => move(index, 1)}
                    disabled={index === calls.length - 1}
                  >
                    <ArrowDown />
                  </Button>
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    aria-label={t('common.delete')}
                    title={t('common.delete')}
                    onClick={() => {
                      setVisible(undefined);
                      onChange(calls.filter((_, i) => i !== index));
                    }}
                  >
                    <Trash />
                  </Button>
                </>
              )}
            </div>
            <div className="grid grid-cols-[auto_minmax(0,1fr)] gap-2">
              <NativeSelect
                wrapperClassName="w-24"
                className="font-mono"
                aria-label={t('jobs.httpMethod')}
                value={call.method}
                onChange={(e) => {
                  const method = e.target.value as HttpCall['method'];
                  update({
                    method,
                    follow: (method === 'GET' || method === 'HEAD') && call.follow,
                    retries: method === 'GET' || method === 'HEAD' ? call.retries : 0,
                  });
                }}
              >
                {requestMethods.map((method) => (
                  <NativeSelectOption key={method}>{method}</NativeSelectOption>
                ))}
              </NativeSelect>
              <Input
                autoComplete="off"
                spellCheck={false}
                className="min-w-0 font-mono text-sm"
                required
                type="url"
                aria-label="URL"
                pattern="https?://.+"
                placeholder="https://example.com/jobs/daily"
                maxLength={4096}
                value={call.url}
                onChange={(e) => update({ url: e.target.value })}
              />
            </div>
            <details
              className="space-y-3"
              open={calls.length === 1}
              onInvalidCapture={(event) => {
                event.currentTarget.open = true;
              }}
            >
              <summary className="cursor-pointer text-xs font-medium text-foreground">
                {t('jobs.httpOptions')}
                <span className="ml-2 font-normal text-muted-foreground">
                  {t('jobs.httpOptionsSummary', {
                    timeout: call.timeout,
                    headers: call.headers.length,
                  })}
                </span>
              </summary>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <label className="flex items-center gap-2 text-xs">
                  {t('jobs.httpSeconds')}
                  <Input
                    type="number"
                    className="h-8 w-20"
                    min={2}
                    max={180}
                    required
                    value={call.timeout || ''}
                    onChange={(e) => update({ timeout: Number(e.target.value) })}
                  />
                </label>
                {read && (
                  <label className="flex items-center gap-2 text-xs">
                    {t('containers.retries')}
                    <NativeSelect
                      wrapperClassName="w-16"
                      size="sm"
                      value={call.retries}
                      onChange={(e) => update({ retries: Number(e.target.value) })}
                    >
                      {[0, 1, 2, 3].map((n) => (
                        <NativeSelectOption key={n}>{n}</NativeSelectOption>
                      ))}
                    </NativeSelect>
                  </label>
                )}
                {read && (
                  <label className="flex items-center gap-1.5 text-xs">
                    <NativeInput
                      type="checkbox"
                      className="size-3.5 accent-primary"
                      checked={call.follow}
                      onChange={(e) => update({ follow: e.target.checked })}
                    />
                    {t('jobs.httpFollow')}
                  </label>
                )}
                <Button
                  className="ml-auto"
                  type="button"
                  size="xs"
                  variant="link"
                  disabled={call.headers.length >= 24}
                  onClick={() => update({ headers: [...call.headers, { name: '', value: '' }] })}
                >
                  <Plus />
                  {t('jobs.httpHeader')}
                </Button>
              </div>
              {!!call.headers.length && (
                <div className="space-y-2">
                  {call.headers.map((entry, i) => (
                    <div className="flex items-center gap-1.5" key={i}>
                      <Input
                        required
                        className="w-2/5 font-mono text-sm"
                        maxLength={128}
                        autoComplete="off"
                        spellCheck={false}
                        aria-label={t('jobs.httpKey')}
                        placeholder={t('jobs.httpKey')}
                        value={entry.name}
                        onChange={(e) => header(i, { name: e.target.value })}
                      />
                      <Input
                        className="min-w-0 flex-1 font-mono text-sm"
                        maxLength={8192}
                        type={show ? 'text' : 'password'}
                        autoComplete="new-password"
                        spellCheck={false}
                        aria-label={t('jobs.httpValue')}
                        placeholder={t('jobs.httpValue')}
                        value={entry.value}
                        onChange={(e) => header(i, { value: e.target.value })}
                      />
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost"
                        aria-label={t('common.delete')}
                        title={t('common.delete')}
                        onClick={() => update({ headers: call.headers.filter((_, j) => i !== j) })}
                      >
                        <Trash />
                      </Button>
                    </div>
                  ))}
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    aria-pressed={show}
                    onClick={() => setVisible(show ? undefined : index)}
                  >
                    {show ? <EyeSlash /> : <Eye />}
                    {t('jobs.httpValues')}
                  </Button>
                </div>
              )}
              {!read && (
                <>
                  <div className="flex flex-wrap items-center gap-1">
                    <span className="mr-2 text-xs text-muted-foreground">Content-Type</span>
                    {(
                      [
                        'application/json',
                        'application/x-www-form-urlencoded',
                        'text/plain',
                      ] as const
                    ).map((kind, i) => (
                      <Button
                        key={kind}
                        type="button"
                        size="xs"
                        title={kind}
                        aria-pressed={media === kind}
                        variant={media === kind ? 'secondary' : 'outline'}
                        disabled={contentType < 0 && call.headers.length >= 24}
                        onClick={() => {
                          if (contentType >= 0) header(contentType, { value: kind });
                          else
                            update({
                              headers: [...call.headers, { name: 'Content-Type', value: kind }],
                            });
                        }}
                      >
                        {['JSON', 'Form', 'Text'][i]}
                      </Button>
                    ))}
                  </div>
                  <label className="grid gap-1.5 text-xs">
                    {t('jobs.httpBody')}
                    <Textarea
                      className="font-mono text-sm"
                      spellCheck={false}
                      autoComplete="off"
                      rows={3}
                      maxLength={65536}
                      placeholder={
                        media === 'application/json'
                          ? '{"action":"sync"}'
                          : media === 'application/x-www-form-urlencoded'
                            ? 'action=sync'
                            : undefined
                      }
                      value={call.body}
                      onChange={(e) => update({ body: e.target.value })}
                    />
                  </label>
                </>
              )}
              {call.method !== 'HEAD' && (
                <label className="grid gap-1.5 text-xs">
                  {t('jobs.httpExpect')}
                  <Input
                    className="font-mono"
                    autoComplete="off"
                    spellCheck={false}
                    maxLength={1024}
                    value={call.expect}
                    placeholder={t('jobs.httpMatchHint')}
                    onChange={(e) => update({ expect: e.target.value })}
                  />
                </label>
              )}
            </details>
            {call.url.startsWith('http://') && (
              <p className="text-xs text-amber-800 dark:text-amber-300">{t('jobs.httpPlain')}</p>
            )}
          </fieldset>
        );
      })}
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={calls.length >= 16}
        onClick={() => onChange([...calls, emptyCall()])}
      >
        <Plus />
        {t('jobs.httpMore')} · {calls.length}/16
      </Button>
    </section>
  );
}
