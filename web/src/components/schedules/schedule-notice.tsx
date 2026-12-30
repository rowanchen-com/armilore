import { useId } from 'react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/hooks/use-i18n';
import { noticeModes, type Notice, type NoticeMode } from '@/lib/notifications';
import { useChannels } from '@/hooks/use-notification-channels';
import { ChannelManager } from '@/components/notifications/channel-manager';

export function ScheduleNotice({
  value,
  existing,
  change,
}: {
  value?: Notice | null;
  existing?: Notice | null;
  change: (next: Notice) => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const mode = value?.mode ?? 'off';
  const active = mode !== 'off';
  const { channels, refresh, loadError, loading } = useChannels(active);
  const selected = channels?.find(
    (c) => c.id === value?.channel_id && c.revision === value.revision,
  );
  const counted = mode === 'failed' || mode === 'incident';
  const reset =
    existing &&
    existing.mode !== 'off' &&
    (existing.mode !== mode ||
      existing.channel_id !== value?.channel_id ||
      (counted && existing.threshold !== (value?.threshold ?? 1)));
  function pick(channelId: number) {
    const channel = channels?.find((c) => c.id === channelId);
    change({
      ...value,
      mode,
      channel_id: channel?.id,
      revision: channel?.revision,
      name: channel?.name,
    });
  }
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Label htmlFor={id}>{t('notice.label')}</Label>
        {active && (
          <ChannelManager
            onChanged={refresh}
            selectedIds={value?.channel_id ? [value.channel_id] : []}
            onSelect={({ id: channel_id, revision }) =>
              change({ ...value, mode, channel_id, revision })
            }
          />
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        <NativeSelect
          id={id}
          wrapperClassName="min-w-36 flex-1"
          value={mode}
          onChange={(e) => change({ ...value, mode: e.target.value as NoticeMode })}
        >
          {noticeModes.map((m) => (
            <NativeSelectOption key={m} value={m}>
              {t(`notice.${m}`)}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        {active && (
          <NativeSelect
            aria-label={t('notice.channels')}
            wrapperClassName="min-w-40 flex-1"
            required
            value={selected?.id ?? ''}
            onChange={(e) => pick(+e.target.value)}
          >
            <NativeSelectOption value="" disabled>
              {t(loading ? 'common.loading' : 'notice.choose')}
            </NativeSelectOption>
            {channels?.map((channel) => (
              <NativeSelectOption key={channel.id} value={channel.id}>
                {channel.name} · {channel.origin}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        )}
      </div>
      {active && loadError && (
        <p className="text-xs text-destructive" role="alert">
          {loadError}
        </p>
      )}
      {active && !!value?.channel_id && channels && !loading && !selected && (
        <p role="alert" className="text-xs text-destructive">
          {t('notice.changed')}
        </p>
      )}
      {counted && (
        <div className="flex items-center gap-3">
          <Label htmlFor={id + '-limit'}>{t('notice.limit')}</Label>
          <Input
            id={id + '-limit'}
            type="number"
            required
            min={1}
            max={100}
            className="w-24"
            value={value?.threshold === 0 ? '' : (value?.threshold ?? 1)}
            onChange={(e) => change({ ...value, mode, threshold: Number(e.target.value) })}
          />
        </div>
      )}
      {active && (
        <div className="space-y-1 text-xs leading-relaxed text-muted-foreground">
          {counted && (
            <p>{t(mode === 'incident' ? 'notice.incidentHint' : 'notice.failureHint')}</p>
          )}
          <p>
            {t('notice.scope')} {t('notice.retries')}
          </p>
        </div>
      )}
      {reset && (
        <p role="status" className="text-xs leading-relaxed text-destructive">
          {t('notice.discard')}
        </p>
      )}
    </div>
  );
}
