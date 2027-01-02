import { useId, useState } from 'react';
import { Bell, Eye, EyeSlash, Plus } from '@phosphor-icons/react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import {
  DialogPresence,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { AsyncButton } from '@/components/common/async-button';
import { CredentialUsername, PasswordInput } from '@/components/common/password-input';
import { useI18n } from '@/hooks/use-i18n';
import { useConfirm } from '@/hooks/use-confirm';
import { useChannels } from '@/hooks/use-notification-channels';
import { api, errorMessage } from '@/lib/api';
import { channelUrl, type Channel } from '@/lib/notifications';

type ChannelRef = Pick<Channel, 'id' | 'revision'>;
interface ChannelActions {
  onChanged: () => void;
  onSelect?: (ref: ChannelRef) => void;
  selectedIds?: number[];
  size?: 'default' | 'sm';
}

export function ChannelManager({ size = 'sm', ...props }: ChannelActions) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button type="button" size={size} variant="outline" onClick={() => setOpen(true)}>
        <Bell />
        {t('notice.channels')}
      </Button>
      <DialogPresence>
        {open && <ChannelsDialog close={() => setOpen(false)} {...props} />}
      </DialogPresence>
    </>
  );
}

function ChannelsDialog({
  close,
  onChanged,
  onSelect,
  selectedIds,
}: ChannelActions & { close: () => void }) {
  const { t } = useI18n();
  const field = useId();
  const confirm = useConfirm();
  const { channels, loading, loadError, refresh } = useChannels(true);
  const [draft, setDraft] = useState<Partial<Channel>>();
  const [replace, setReplace] = useState(false);
  const [url, setUrl] = useState('');
  const [showUrl, setShowUrl] = useState(false);
  const [token, setToken] = useState('');
  const [saving, setSaving] = useState(false);
  const edit = (item?: Channel) => {
    setDraft(item ?? { name: '' });
    setReplace(!item);
    setShowUrl(false);
    setUrl('');
    setToken('');
  };
  const reset = () => {
    setDraft(undefined);
    setShowUrl(false);
    setUrl('');
    setToken('');
    setReplace(false);
  };

  async function save() {
    if (!draft?.name?.trim() || saving) return;
    setSaving(true);
    try {
      if (
        replace &&
        draft.id &&
        !(await confirm({
          title: t('notice.rotate'),
          description: t('notice.rotateHint', { n: draft.subscribers ?? 0 }),
          confirmText: t('common.save'),
          destructive: true,
        }))
      )
        return;
      const saved = await api.post<ChannelRef>(channelUrl, {
        id: draft.id,
        revision: draft.revision,
        name: draft.name.trim(),
        destination: replace ? { url: url.trim(), token } : undefined,
      });
      onChanged();
      if (onSelect && (!draft.id || selectedIds?.includes(draft.id))) {
        onSelect(saved);
        close();
      } else {
        reset();
        refresh();
      }
      toast.success(t('common.changesSaved'));
    } catch (err) {
      toast.error(errorMessage(err));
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
          <DialogTitle>{t('notice.channels')}</DialogTitle>
          <DialogDescription>{t('notice.payload')}</DialogDescription>
        </DialogHeader>
        {draft ? (
          <form
            className="space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              e.stopPropagation();
              void save();
            }}
          >
            <fieldset disabled={saving} className="min-w-0 space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor={field}>{t('common.name')}</Label>
                <Input
                  id={field}
                  autoComplete="off"
                  required
                  maxLength={80}
                  value={draft.name ?? ''}
                  onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                />
              </div>
              {!!draft.id && (
                <div className="flex items-center justify-between gap-2 rounded-md border p-3">
                  <div className="min-w-0">
                    <Label htmlFor={field + '-rotate'}>{t('notice.rotate')}</Label>
                    <p className="truncate font-mono text-xs text-muted-foreground">
                      {draft.origin}
                    </p>
                  </div>
                  <Switch
                    id={field + '-rotate'}
                    checked={replace}
                    onCheckedChange={(enabled) => {
                      setReplace(enabled);
                      setShowUrl(false);
                    }}
                  />
                </div>
              )}
              {replace && (
                <>
                  <CredentialUsername value={draft.name ?? ''} />
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between">
                      <Label htmlFor={field + '-url'}>{t('notice.url')}</Label>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        aria-label={t('notice.toggleUrl')}
                        aria-pressed={showUrl}
                        onClick={() => setShowUrl(!showUrl)}
                      >
                        {showUrl ? <EyeSlash /> : <Eye />}
                      </Button>
                    </div>
                    <Input
                      id={field + '-url'}
                      autoComplete="off"
                      spellCheck={false}
                      required
                      type={showUrl ? 'url' : 'password'}
                      pattern="https://.+"
                      placeholder="https://"
                      maxLength={4096}
                      value={url}
                      onChange={(e) => setUrl(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor={field + '-token'}>{t('notice.token')}</Label>
                    <PasswordInput
                      id={field + '-token'}
                      autoComplete="new-password"
                      maxLength={4096}
                      value={token}
                      onChange={(e) => setToken(e.target.value)}
                    />
                  </div>
                  <p className="text-xs text-muted-foreground">{t('notice.secret')}</p>
                </>
              )}
            </fieldset>
            <DialogFooter>
              <Button type="button" variant="outline" disabled={saving} onClick={reset}>
                {t('common.cancel')}
              </Button>
              <Button
                type="submit"
                disabled={saving || !draft.name?.trim() || (replace && !url.trim())}
                aria-busy={saving}
              >
                {t('common.save')}
              </Button>
            </DialogFooter>
          </form>
        ) : (
          <>
            {loadError && (
              <p role="alert" className="text-sm text-destructive">
                {loadError}
              </p>
            )}
            {!channels?.length && !loadError && (
              <p className="py-6 text-center text-sm text-muted-foreground">
                {t(!channels || loading ? 'common.loading' : 'common.empty')}
              </p>
            )}
            <div className="divide-y">
              {channels?.map((item) => (
                <div
                  key={item.id}
                  className="flex flex-wrap items-center justify-between gap-2 py-3"
                >
                  <div className="min-w-0 flex-1 basis-44">
                    <div className="truncate text-sm font-medium" title={item.name}>
                      {item.name}
                    </div>
                    <p className="break-all font-mono text-xs text-muted-foreground">
                      {item.origin}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {t('notice.bound', { n: item.subscribers })}
                    </p>
                  </div>
                  <div className="flex gap-1">
                    <Button size="sm" variant="ghost" type="button" onClick={() => edit(item)}>
                      {t('common.edit')}
                    </Button>
                    <AsyncButton
                      size="sm"
                      variant="ghost"
                      disabled={item.subscribers > 0}
                      className="text-destructive"
                      confirm={{
                        title: t('common.delete') + ' · ' + item.name,
                        description: t('notice.removeHint'),
                        destructive: true,
                      }}
                      onClick={async () => {
                        await api.delete(channelUrl + '/' + item.id + '?revision=' + item.revision);
                        refresh();
                        onChanged();
                      }}
                    >
                      {t('common.delete')}
                    </AsyncButton>
                  </div>
                </div>
              ))}
            </div>
            <DialogFooter className="mt-3">
              <Button variant="outline" type="button" disabled={loading} onClick={refresh}>
                {t('common.refresh')}
              </Button>
              <Button type="button" onClick={() => edit()}>
                <Plus weight="bold" />
                {t('notice.newChannel')}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
