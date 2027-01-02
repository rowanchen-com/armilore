import { useState } from 'react';
import { toast } from 'sonner';
import { NativeInput } from '@/components/ui/native-input';
import { Button } from '@/components/ui/button';
import { AsyncButton } from '@/components/common/async-button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { useI18n } from '@/hooks/use-i18n';
import { api } from '@/lib/api';
import type { Website } from './types';

export type SiteDetail = { site: Website; action: 'remark' | 'delete' };

export function SiteDetailDialog({
  detail,
  close,
  reload,
}: {
  detail: SiteDetail;
  close: () => void;
  reload: () => Promise<void>;
}) {
  const { site, action } = detail;
  const { t } = useI18n();
  const deleting = action === 'delete';
  const [remark, setRemark] = useState(site.remark);
  const [files, setFiles] = useState(false);
  const [saving, setSaving] = useState(false);
  const independent =
    (['static', 'php'].includes(site.site_type) ||
      (site.site_type === 'proxy' && !!site.spec?.root)) &&
    !site.spec?.subsite_parent_id;
  async function save() {
    setSaving(true);
    try {
      const path = '/websites/' + site.id;
      if (deleting) {
        const query = new URLSearchParams({
          revision: String(site.revision),
          delete_files: String(files),
        });
        const result = await api.delete<{ cleanup_error?: string }>(path + '?' + query);
        if (result.cleanup_error) toast.warning(t('web.deleted') + ' · ' + result.cleanup_error);
        else toast.success(t('web.deleted'));
      } else {
        await api.put(path + '/remark', { revision: site.revision, remark });
        toast.success(t('web.remarkSaved'));
      }
      close();
      await reload();
    } finally {
      setSaving(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) close();
      }}
    >
      <DialogContent aria-describedby={undefined} showCloseButton={!saving}>
        <DialogHeader>
          <DialogTitle className="wrap-anywhere">
            {deleting
              ? t('web.deleteTitle', { domain: site.primary_domain })
              : t('web.remark') + ' · ' + site.primary_domain}
          </DialogTitle>
        </DialogHeader>
        {deleting ? (
          <div className="space-y-3 text-sm">
            <p className="text-muted-foreground">
              {!files && independent && t('web.deleteDesc')} {t('bk.afterDeletion')}
            </p>
            {independent && (
              <label className="flex cursor-pointer items-start gap-2 rounded-md border border-border-strong p-3">
                <NativeInput
                  type="checkbox"
                  className="mt-0.5 size-4 shrink-0"
                  disabled={saving}
                  checked={files}
                  onChange={(e) => setFiles(e.target.checked)}
                />
                <span className={files ? 'text-destructive' : undefined}>
                  {t('web.deleteFiles')}
                  <code className="mt-1 block text-xs wrap-anywhere">{site.document_root}</code>
                </span>
              </label>
            )}
          </div>
        ) : (
          <Textarea
            autoFocus
            aria-label={t('web.remark')}
            rows={4}
            value={remark}
            disabled={saving}
            maxLength={2000}
            onChange={(e) => setRemark(e.target.value)}
          />
        )}
        <DialogFooter>
          <Button variant="outline" disabled={saving} onClick={close}>
            {t('common.cancel')}
          </Button>
          <AsyncButton
            variant={deleting ? 'destructive' : 'default'}
            disabled={!deleting && remark === site.remark}
            onClick={save}
          >
            {t(deleting ? 'common.delete' : 'common.save')}
          </AsyncButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
