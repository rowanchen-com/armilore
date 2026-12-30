import { Link } from 'react-router';
import { useState } from 'react';
import { AsyncButton } from '@/components/common/async-button';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Switch } from '@/components/ui/switch';
import { useI18n } from '@/hooks/use-i18n';
import { api } from '@/lib/api';
import type { SiteGroup } from './types';

interface SelectProps {
  groups: SiteGroup[];
  value: number;
  onChange: (id: number) => void;
  filter?: boolean;
}

export function GroupSelect({ groups, value, onChange, filter }: SelectProps) {
  const { t } = useI18n();
  return (
    <NativeSelect
      wrapperClassName={filter ? 'w-auto max-w-52' : 'w-full min-w-0'}
      size={filter ? 'sm' : 'default'}
      aria-label={t('siteGroup.title')}
      value={value}
      onChange={(e) => onChange(Number(e.target.value))}
    >
      {filter && <NativeSelectOption value={-1}>{t('siteGroup.all')}</NativeSelectOption>}
      {!filter && value === -1 && (
        <NativeSelectOption value={-1} disabled>
          {t('siteGroup.choose')}
        </NativeSelectOption>
      )}
      <NativeSelectOption value={0}>{t('siteGroup.none')}</NativeSelectOption>
      {groups.map((group) => (
        <NativeSelectOption value={group.id} key={group.id}>
          {group.name}
          {filter
            ? ' (' + group.count + ')'
            : group.is_default
              ? ' · ' + t('siteGroup.default')
              : ''}
        </NativeSelectOption>
      ))}
    </NativeSelect>
  );
}

interface ManagerProps {
  groups: SiteGroup[];
  reload: () => Promise<void>;
  onClose: () => void;
}

export function SiteGroups({ groups, reload, onClose }: ManagerProps) {
  const { t } = useI18n();
  const [editing, setEditing] = useState<SiteGroup>();
  const [name, setName] = useState('');
  const [isDefault, setDefault] = useState(false);
  const [busy, setBusy] = useState(false);
  const trimmed = name.trim();
  const duplicate = groups.some(
    (g) => g.id !== editing?.id && g.name.toLowerCase() === trimmed.toLowerCase(),
  );

  function edit(group?: SiteGroup) {
    setEditing(group);
    setName(group?.name ?? '');
    setDefault(group?.is_default ?? false);
  }

  async function change(remove?: SiteGroup) {
    setBusy(true);
    try {
      if (remove) {
        await api.delete('/websites/groups/' + remove.id + '?revision=' + remove.revision);
      } else {
        await api.post('/websites/groups', {
          id: editing?.id,
          revision: editing?.revision,
          name: trimmed,
          is_default: isDefault,
        });
      }
      edit();
    } finally {
      await reload();
      setBusy(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent className="max-w-lg" showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>{t('siteGroup.manage')}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3" inert={busy}>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              aria-label={t('siteGroup.name')}
              placeholder={t('siteGroup.name')}
              maxLength={48}
              value={name}
              className="min-w-32 flex-1"
              onChange={(e) => setName(e.target.value)}
            />
            {editing && (
              <Button size="sm" variant="ghost" onClick={() => edit()}>
                {t('common.cancel')}
              </Button>
            )}
            <AsyncButton
              size="sm"
              onClick={() => change()}
              disabled={
                busy ||
                !trimmed ||
                duplicate ||
                (editing?.name === trimmed && editing.is_default === isDefault)
              }
            >
              {t(editing ? 'common.save' : 'common.create')}
            </AsyncButton>
          </div>
          {duplicate && (
            <p role="alert" className="text-xs text-destructive">
              {t('siteGroup.duplicate')}
            </p>
          )}
          <label className="flex items-center gap-2 text-sm">
            <Switch
              checked={isDefault}
              onCheckedChange={setDefault}
              aria-label={t('siteGroup.setDefault')}
            />
            {t('siteGroup.setDefault')}
          </label>
          <p className="text-xs leading-relaxed text-muted-foreground">{t('siteGroup.hint')}</p>
          {groups.length > 0 && (
            <div className="max-h-[45dvh] divide-y overflow-y-auto rounded-md border">
              {groups.map((group) => (
                <div key={group.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm">
                  <span className="min-w-20 flex-1 wrap-anywhere">
                    {group.name} ({group.count})
                    <Link
                      className="block w-fit text-xs text-primary hover:underline"
                      to={'/schedules?group=' + group.id}
                      onClick={onClose}
                    >
                      {t('jobs.groupPlans', { count: group.schedules })}
                    </Link>
                  </span>
                  {group.is_default && <Badge variant="secondary">{t('siteGroup.default')}</Badge>}
                  <Button variant="outline" size="xs" onClick={() => edit(group)}>
                    {t('common.edit')}
                  </Button>
                  <AsyncButton
                    size="xs"
                    variant="ghost"
                    className="text-destructive"
                    disabled={
                      !!editing || group.count > 0 || group.is_default || group.schedules > 0
                    }
                    confirm={{
                      title: t('siteGroup.delete'),
                      description: group.name,
                      destructive: true,
                    }}
                    onClick={() => change(group)}
                  >
                    {t('common.delete')}
                  </AsyncButton>
                </div>
              ))}
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
