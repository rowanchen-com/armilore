import { useId, useState } from 'react';
import { toast } from 'sonner';
import { NativeInput } from '@/components/ui/native-input';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogDescription,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { AlertTarget } from './alert-target';
import { Switch } from '@/components/ui/switch';
import { ChannelManager } from '@/components/notifications/channel-manager';
import { useChannels } from '@/hooks/use-notification-channels';
import { useI18n } from '@/hooks/use-i18n';
import { api, ApiRequestError, errorMessage } from '@/lib/api';
import {
  metrics,
  metricKeys,
  healthMetric,
  intervalSeconds,
  targetKind,
  operators,
  rulesPath,
  unit,
  type Metric,
  type AlertRule,
  type Targets,
} from '@/lib/monitor/alerts';

export function AlertRuleEditor({
  initial,
  targets,
  close,
  refresh,
}: {
  initial: AlertRule;
  targets: Targets;
  close: () => void;
  refresh: () => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const [rule, setRule] = useState(initial);
  const [saving, setSaving] = useState(false);
  const { channels, refresh: reload, loadError, loading } = useChannels(true);
  const [stale, setStale] = useState(false);
  const patch = (values: Partial<AlertRule>) => setRule((current) => ({ ...current, ...values }));
  const kind = targetKind(rule.metric);
  const isHealth = healthMetric(rule.metric);
  const isExpiry = unit(rule.metric) === 'days';
  const changed = rule.channels.some(
    (ref) => !channels?.some((c) => c.id === ref.id && c.revision === ref.revision),
  );
  const selectedIds = rule.channels.map((c) => c.id);
  function choose(ref: AlertRule['channels'][number], checked: boolean) {
    const others = rule.channels.filter((c) => c.id !== ref.id);
    patch({ channels: checked ? [...others, { id: ref.id, revision: ref.revision }] : others });
  }
  const suffix = unit(rule.metric);
  const [threshold, setThreshold] = useState(String(initial.threshold));
  const [hits, setHits] = useState(String(initial.hits));
  const [clearHits, setClearHits] = useState(String(initial.clear_hits));
  const [interval, setIntervalMinutes] = useState(String(initial.repeat_minutes));
  const [limit, setLimit] = useState(String(initial.repeat_limit));
  const repeats = rule.channels.length > 0 && Number(interval) > 0;
  async function save() {
    if (saving || changed || stale) return;
    setSaving(true);
    try {
      const next: AlertRule = {
        ...rule,
        name: rule.name.trim(),
        threshold: Number(threshold),
        hits: Number(hits),
        clear_hits: Number(clearHits),
        repeat_minutes: rule.channels.length ? Number(interval) : 0,
        repeat_limit: repeats ? Number(limit) : initial.repeat_limit,
      };
      if (next.id) await api.put(rulesPath, { rules: [next] });
      else await api.post(rulesPath, next);
      toast.success(t('common.changesSaved'));
      refresh();
      close();
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 409) {
        setStale(true);
        refresh();
      } else toast.error(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(v) => {
        if (!v && !saving) close();
      }}
    >
      <DialogContent className="max-w-xl" showCloseButton={!saving}>
        <DialogHeader>
          <DialogTitle>
            {t('mon.thresholdRules')} · {t(initial.id ? 'common.edit' : 'common.create')}
          </DialogTitle>
          <DialogDescription>
            {t('mon.sampleHint', { seconds: intervalSeconds(rule.metric) })}
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <fieldset disabled={saving || stale} className="min-w-0 space-y-4">
            <div className="flex items-center gap-3">
              <Input
                placeholder={t('mon.ruleName')}
                aria-label={t('common.name')}
                maxLength={80}
                value={rule.name}
                onChange={(e) => patch({ name: e.target.value })}
              />
              <Label htmlFor={id + '-enabled'} className="shrink-0">
                {t(rule.enabled ? 'common.enabled' : 'common.disabled')}
              </Label>
              <Switch
                id={id + '-enabled'}
                checked={rule.enabled}
                onCheckedChange={(enabled) => patch({ enabled })}
              />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="min-w-0 space-y-1.5">
                <Label htmlFor={id + '-metric'}>{t('mon.metric')}</Label>
                <NativeSelect
                  id={id + '-metric'}
                  value={rule.metric}
                  onChange={(e) => {
                    const metric = e.target.value as Metric;
                    const next = unit(metric);
                    if (next === 'count' && metric !== 'website_5xx') {
                      setThreshold('1');
                      patch({ metric, target: '', operator: 'gte', hits: 1, clear_hits: 1 });
                      return;
                    }
                    if (
                      metric !== rule.metric &&
                      (metric === 'website_error' || metric === 'website_5xx')
                    ) {
                      setThreshold(metric === 'website_error' ? '5' : '10');
                      patch({ operator: 'gte' });
                    } else if (next !== suffix || (kind === 'website' && metric !== rule.metric)) {
                      setThreshold(
                        next === 'days'
                          ? '14'
                          : next === 'up'
                            ? '1'
                            : next === '%'
                              ? '90'
                              : next
                                ? '10'
                                : '2',
                      );
                      patch({ operator: next === 'days' ? 'lte' : next === 'up' ? 'lt' : 'gte' });
                    }
                    patch({ metric, target: targetKind(metric) === kind ? rule.target : '' });
                  }}
                >
                  {metricKeys.map((key) => (
                    <NativeSelectOption key={key} value={key}>
                      {t(metrics[key])}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
              </div>
              {isHealth ? (
                <p className="self-center text-xs leading-relaxed text-muted-foreground">
                  {t(rule.metric === 'database' ? 'mon.databaseHint' : 'mon.healthHint')}
                </p>
              ) : (
                <div className="min-w-0 space-y-1.5">
                  <Label htmlFor={id + '-threshold'}>
                    {isExpiry
                      ? t('mon.expiryLimit')
                      : t('mon.threshold') +
                        ' ' +
                        (suffix === 'count'
                          ? rule.metric === 'website_5xx'
                            ? t('mon.requests')
                            : ''
                          : suffix)}
                  </Label>
                  <div className="flex gap-1.5">
                    {!isExpiry && (
                      <NativeSelect
                        wrapperClassName="w-20 shrink-0"
                        aria-label={t('mon.operator')}
                        value={rule.operator}
                        onChange={(e) =>
                          patch({ operator: e.target.value as AlertRule['operator'] })
                        }
                      >
                        {Object.entries(operators).map(([key, symbol]) => (
                          <NativeSelectOption key={key} value={key}>
                            {symbol}
                          </NativeSelectOption>
                        ))}
                      </NativeSelect>
                    )}
                    <Input
                      id={id + '-threshold'}
                      required
                      type="number"
                      step={isExpiry || suffix === 'count' ? 1 : 'any'}
                      min={0}
                      max={isExpiry ? 3650 : suffix === '%' ? 100 : 1e9}
                      value={threshold}
                      onChange={(e) => setThreshold(e.target.value)}
                    />
                  </div>
                </div>
              )}
              {kind === 'website' && (
                <p className="text-xs text-muted-foreground sm:col-span-2">
                  {t('mon.trafficHint')}
                </p>
              )}
              {kind && (
                <AlertTarget
                  kind={kind}
                  targets={targets}
                  value={rule.target}
                  onChange={(target) => patch({ target })}
                />
              )}
              <div className="space-y-1.5">
                <Label htmlFor={id + '-hits'}>{t('mon.hits')}</Label>
                <Input
                  type="number"
                  required
                  min={1}
                  max={720}
                  id={id + '-hits'}
                  value={hits}
                  onChange={(e) => setHits(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={id + '-clear'}>{t('mon.clearHits')}</Label>
                <Input
                  type="number"
                  required
                  min={1}
                  max={720}
                  id={id + '-clear'}
                  value={clearHits}
                  onChange={(e) => setClearHits(e.target.value)}
                />
              </div>
            </div>
            <div className="space-y-2 border-t pt-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm font-medium" id={id + '-channel'}>
                  {t('mon.alertNotice')} ·{' '}
                  {rule.channels.length
                    ? t('mon.subscribers', { n: rule.channels.length })
                    : t('mon.local')}
                </span>
                <ChannelManager
                  selectedIds={selectedIds}
                  onChanged={() => {
                    reload();
                    refresh();
                  }}
                  onSelect={(ref) => choose(ref, true)}
                />
              </div>
              {loading && !channels && (
                <p className="text-xs text-muted-foreground">{t('common.loading')}</p>
              )}
              {channels && channels.length > 0 && (
                <div
                  className="max-h-40 divide-y overflow-y-auto rounded-md border"
                  role="group"
                  aria-labelledby={id + '-channel'}
                >
                  {channels.map((channel) => {
                    const ref = rule.channels.find((c) => c.id === channel.id);
                    const outdated = ref && ref.revision !== channel.revision;
                    return (
                      <label
                        key={channel.id}
                        className="flex cursor-pointer items-center gap-3 px-3 py-2 hover:bg-muted/60"
                      >
                        <NativeInput
                          type="checkbox"
                          className="size-4 shrink-0 accent-primary"
                          checked={!!ref}
                          onChange={(e) => choose(channel, e.target.checked)}
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block break-all text-sm font-medium">
                            {channel.name}
                          </span>
                          <span className="block break-all text-xs text-muted-foreground">
                            {channel.origin}
                          </span>
                        </span>
                        {outdated && (
                          <span className="text-xs text-destructive">{t('notice.changed')}</span>
                        )}
                      </label>
                    );
                  })}
                </div>
              )}
              {channels &&
                rule.channels
                  .filter((ref) => !channels.some((c) => c.id === ref.id))
                  .map((ref) => (
                    <Button
                      type="button"
                      key={ref.id}
                      size="sm"
                      variant="outline"
                      onClick={() => choose(ref, false)}
                    >
                      {t('mon.unlinkMissing', { id: ref.id })}
                    </Button>
                  ))}
              {loadError && (
                <p role="alert" className="text-xs text-destructive">
                  {loadError}
                </p>
              )}
              {channels && changed && !loading && (
                <p role="alert" className="text-xs text-destructive">
                  {t('notice.changed')}
                </p>
              )}
              {rule.channels.length > 0 && (
                <>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <Label htmlFor={id + '-repeat'}>{t('mon.repeat')}</Label>
                      <Input
                        id={id + '-repeat'}
                        required
                        type="number"
                        min={0}
                        max={1440}
                        value={interval}
                        onChange={(e) => setIntervalMinutes(e.target.value)}
                      />
                    </div>
                    {repeats && (
                      <div className="space-y-1.5">
                        <Label htmlFor={id + '-limit'}>{t('mon.limit')}</Label>
                        <Input
                          id={id + '-limit'}
                          required
                          type="number"
                          min={1}
                          max={100}
                          value={limit}
                          onChange={(e) => setLimit(e.target.value)}
                        />
                      </div>
                    )}
                  </div>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    {t('mon.notifyHint')}
                  </p>
                </>
              )}
            </div>
            {!!initial.id && <p className="text-xs text-muted-foreground">{t('mon.changeHint')}</p>}
          </fieldset>
          {stale && (
            <p className="text-sm text-destructive" role="alert">
              {t('mon.ruleChanged')}
            </p>
          )}
          <DialogFooter>
            <Button type="button" disabled={saving} variant="outline" onClick={close}>
              {t('common.cancel')}
            </Button>
            <Button type="submit" disabled={saving || changed || stale} aria-busy={saving}>
              {t('common.save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
