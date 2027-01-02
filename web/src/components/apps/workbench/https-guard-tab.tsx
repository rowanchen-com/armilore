import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import type { HttpsGuard } from '@/lib/apps/types';
import { CapabilityPanel } from './capability-panel';

const settings = [
  { key: 'anti_hijack', label: 'apps.guard.antiHijack', hint: 'apps.guard.antiHijackHint' },
  { key: 'reject_default_handshake', label: 'apps.guard.reject', hint: 'apps.guard.rejectHint' },
  { key: 'custom_port_redirect', label: 'apps.guard.redirect', hint: 'apps.guard.redirectHint' },
] as const;

export function HttpsGuardTab({
  installId,
  busy,
  draft,
  saving,
  onSaving,
  onChange,
}: {
  installId: number;
  busy: boolean;
  draft?: HttpsGuard;
  saving: boolean;
  onSaving: (saving: boolean) => void;
  onChange: (draft?: HttpsGuard) => void;
}) {
  const { t } = useI18n();
  const path = `/apps/installed/${installId}/https-guard`;
  async function save(refresh: () => void) {
    if (!draft || saving || busy) return;
    onSaving(true);
    try {
      await api.put<HttpsGuard>(path, draft);
      onChange(undefined);
      toast.success(t('common.changesSaved'));
      refresh();
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      onSaving(false);
    }
  }

  return (
    <CapabilityPanel<HttpsGuard>
      title={t('apps.tab.guard')}
      path={path}
      busy={busy}
      dirty={!!draft}
    >
      {(data, refresh) => {
        const values = draft ?? data;
        function toggle(key: keyof HttpsGuard, checked: boolean) {
          const next = { ...values, [key]: checked };
          onChange(settings.some((item) => next[item.key] !== data[item.key]) ? next : undefined);
        }
        return (
          <>
            <div className="divide-y rounded-lg border px-4">
              {settings.map(({ key, label, hint }) => (
                <div key={key} className="flex items-center justify-between gap-5 py-4">
                  <div className="space-y-1">
                    <label className="font-medium" htmlFor={key}>
                      {t(label)}
                    </label>
                    <p id={key + '-hint'} className="text-sm text-muted-foreground">
                      {t(hint)}
                    </p>
                  </div>
                  <Switch
                    id={key}
                    aria-describedby={key + '-hint'}
                    disabled={saving}
                    checked={values[key]}
                    onCheckedChange={(checked) => toggle(key, checked)}
                  />
                </div>
              ))}
            </div>
            {(values.anti_hijack || values.reject_default_handshake) && (
              <p className="text-sm text-warning">{t('apps.guard.conflict')}</p>
            )}
            <div className="flex flex-wrap items-center justify-end gap-2">
              <Button
                variant="outline"
                disabled={!draft || saving}
                onClick={() => onChange(undefined)}
              >
                {t('common.cancel')}
              </Button>
              <Button disabled={!draft || saving} onClick={() => void save(refresh)}>
                {saving && <Spinner />}
                {t('common.save')}
              </Button>
            </div>
          </>
        );
      }}
    </CapabilityPanel>
  );
}
