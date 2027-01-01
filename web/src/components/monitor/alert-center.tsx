import { useCallback, useState } from 'react';
import { BellSlash, BellRinging, Plus, PencilSimple, Trash } from '@phosphor-icons/react';
import { toast } from 'sonner';
import { DialogPresence } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { AsyncButton } from '@/components/common/async-button';
import { ChannelManager } from '@/components/notifications/channel-manager';
import { useAuth } from '@/hooks/use-auth';
import { useConfirm } from '@/hooks/use-confirm';
import { useI18n } from '@/hooks/use-i18n';
import { usePolling, type PollFetcher } from '@/hooks/use-polling';
import { api, ApiRequestError, errorMessage } from '@/lib/api';
import {
  conditionLabel,
  measure,
  newRule,
  rulesPath,
  type AlertRule,
  type RuleRow,
  type Targets,
} from '@/lib/monitor/alerts';
import { AlertRuleEditor } from './alert-rule-editor';
import { AlertEvents } from './alert-events';
import { SilenceEditor } from './silence-editor';
import { formatTimestamp } from '@/lib/format';

function Readings({ row }: { row: RuleRow }) {
  const { t } = useI18n();
  if (!row.enabled) return null;
  if (!row.observations.length)
    return <div className="text-xs text-muted-foreground">{t('mon.unavailable')}</div>;
  return (
    <div className="max-h-28 space-y-1 overflow-auto text-xs tabular-nums">
      {row.observations.map((obs) => {
        const pending = obs.matched !== obs.active;
        return (
          <div key={obs.target} className="flex items-baseline gap-2">
            {obs.target && (
              <span className="truncate" title={obs.target}>
                {obs.target}
              </span>
            )}
            <span className="shrink-0">{measure(row.metric, obs.value, t)}</span>
            <span className={obs.active ? 'text-destructive' : 'text-muted-foreground'}>
              {pending
                ? t(obs.matched ? 'mon.pending' : 'mon.clearing') +
                  ' ' +
                  obs.samples +
                  '/' +
                  (obs.matched ? row.hits : row.clear_hits)
                : obs.active
                  ? t('mon.firing')
                  : t('mon.normal')}
            </span>
          </div>
        );
      })}
    </div>
  );
}

export function AlertCenter(targets: Targets) {
  const { t } = useI18n();
  const { isAdmin } = useAuth();
  const confirm = useConfirm();
  const [rules, setRules] = useState<RuleRow[]>();
  const [editing, setEditing] = useState<AlertRule>();
  const [muting, setMuting] = useState<RuleRow>();
  const [busy, setBusy] = useState(false);
  const [tick, setTick] = useState(0);
  const load = useCallback(
    async (read: PollFetcher) => setRules(await read<RuleRow[]>(rulesPath)),
    [],
  );
  const poll = usePolling(load, { delayMs: 0, pollMs: 5000 });
  function refresh() {
    poll.refresh();
    setTick((old) => old + 1);
  }
  async function toggle(rule: AlertRule, enabled: boolean) {
    if (busy) return;
    setBusy(true);
    try {
      if (
        !enabled &&
        !(await confirm({
          title: rule.name || conditionLabel(rule, t),
          description: t('mon.changeHint'),
          confirmText: t('common.confirm'),
        }))
      )
        return;
      await api.put(rulesPath, { rules: [{ ...rule, enabled }] });
    } catch (error) {
      toast.error(
        error instanceof ApiRequestError && error.status === 409
          ? t('mon.ruleChanged')
          : errorMessage(error),
      );
    } finally {
      refresh();
      setBusy(false);
    }
  }
  return (
    <div className="grid min-w-0 items-start gap-grid xl:grid-cols-[minmax(340px,2fr)_minmax(0,3fr)]">
      <Card className="min-w-0">
        <CardHeader className="flex-wrap gap-2">
          <CardTitle>
            <BellRinging className="size-4 text-primary" />
            {t('mon.thresholdRules')}
          </CardTitle>
          {isAdmin ? (
            <div className="flex flex-wrap gap-2">
              <ChannelManager size="default" onChanged={refresh} />
              <Button onClick={() => setEditing(newRule())}>
                <Plus weight="bold" />
                {t('mon.newAlert')}
              </Button>
            </div>
          ) : (
            <span className="text-xs text-muted-foreground">{t('mon.readOnly')}</span>
          )}
        </CardHeader>
        <CardContent className="divide-y py-0">
          {poll.loadError && (
            <p role="alert" className="py-4 text-sm text-destructive">
              {poll.loadError}
            </p>
          )}
          {!poll.loadError && !rules?.length && (
            <p className="py-6 text-center text-sm text-muted-foreground">
              {t(rules ? 'common.empty' : 'common.loading')}
            </p>
          )}
          {rules?.map((row) => {
            const { observations, silence, ...rule } = row;
            const title = rule.name || conditionLabel(rule, t);
            return (
              <div key={rule.id} className="flex items-start gap-3 py-3">
                <Switch
                  className="mt-1"
                  aria-label={title}
                  disabled={!isAdmin || busy || !!poll.loadError}
                  checked={rule.enabled}
                  onCheckedChange={(enabled) => void toggle(rule, enabled)}
                />
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="break-all text-sm font-medium">{title}</div>
                  {rule.name && (
                    <div className="break-all text-xs text-muted-foreground">
                      {conditionLabel(rule, t)}
                    </div>
                  )}
                  <div className="text-xs text-muted-foreground">
                    {t('mon.samples', { raise: rule.hits, clear: rule.clear_hits })}
                    {isAdmin &&
                      ' · ' +
                        (rule.channels.length
                          ? t('mon.subscribers', { n: rule.channels.length })
                          : t('mon.local'))}
                  </div>
                  {silence && (
                    <div className="break-words text-xs text-warning">
                      {t('mon.mutedUntil', { time: formatTimestamp(silence.until) })}
                      {silence.actor && ' · ' + silence.actor}
                      {silence.note && ' · ' + silence.note}
                    </div>
                  )}
                  {!poll.loadError && <Readings row={{ ...rule, observations }} />}
                </div>
                {isAdmin && (
                  <div className="flex shrink-0">
                    {rule.enabled && rule.channels.length > 0 && (
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        title={t('mon.mute')}
                        aria-label={t('mon.mute') + ' ' + title}
                        disabled={busy || !!poll.loadError}
                        onClick={() => setMuting(row)}
                      >
                        <BellSlash className={silence ? 'text-warning' : undefined} />
                      </Button>
                    )}
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      title={t('common.edit')}
                      aria-label={t('common.edit') + ' ' + title}
                      disabled={busy || !!poll.loadError}
                      onClick={() => setEditing(rule)}
                    >
                      <PencilSimple />
                    </Button>
                    <AsyncButton
                      size="icon-sm"
                      variant="ghost"
                      disabled={busy || !!poll.loadError}
                      title={t('common.delete')}
                      aria-label={t('common.delete') + ' ' + title}
                      confirm={{
                        title: t('common.delete') + ' · ' + title,
                        description: t('mon.changeHint'),
                        destructive: true,
                      }}
                      onClick={async () => {
                        try {
                          await api.delete(
                            rulesPath +
                              '/' +
                              rule.id +
                              '?revision=' +
                              rule.revision +
                              '&silence_revision=' +
                              rule.silence_revision,
                          );
                        } finally {
                          refresh();
                        }
                      }}
                    >
                      <Trash className="text-destructive" />
                    </AsyncButton>
                  </div>
                )}
              </div>
            );
          })}
        </CardContent>
      </Card>
      <AlertEvents tick={tick} />
      <DialogPresence>
        {muting && isAdmin && (
          <SilenceEditor rule={muting} close={() => setMuting(undefined)} refresh={refresh} />
        )}
      </DialogPresence>
      <DialogPresence>
        {editing && isAdmin && (
          <AlertRuleEditor
            initial={editing}
            targets={targets}
            close={() => setEditing(undefined)}
            refresh={refresh}
          />
        )}
      </DialogPresence>
    </div>
  );
}
