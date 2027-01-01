import { useRef, useState } from 'react';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/common/async-button';
import { Button } from '@/components/ui/button';
import {
  DialogPresence,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useConfirm } from '@/hooks/use-confirm';
import { useI18n } from '@/hooks/use-i18n';
import { api, ApiRequestError, errorMessage } from '@/lib/api';
import { SiteChangeReview } from './site-change-review';
import { SiteFormFields } from './site-form-fields';
import { SiteSaveResult } from './site-save-result';
import type { ApplyResponse, SiteGroup, SiteReview, Website } from './types';
import { useSiteForm, type SiteFormOptions } from './use-site-form';

interface SiteFormDialogProps extends SiteFormOptions {
  groups: SiteGroup[];
  open: boolean;
  onEditSaved: (site: Website) => void;
  onClose: () => void;
  onSaved: () => Promise<void>;
}

export function SiteFormDialog(props: SiteFormDialogProps) {
  const formKey = props.editing
    ? `edit-${props.editing.id}`
    : props.initialProxyPort
      ? `proxy-${props.initialProxyScheme}-${props.initialProxyPort}`
      : 'new';
  return (
    <DialogPresence>{props.open && <SiteFormDialogBody key={formKey} {...props} />}</DialogPresence>
  );
}

function SiteFormDialogBody(props: SiteFormDialogProps) {
  const { groups, editing, sites, onEditSaved, onClose, onSaved } = props;
  const { t } = useI18n();
  const confirm = useConfirm();
  const submitButton = useRef<HTMLButtonElement>(null);
  // Rendering during input capture can restore a controlled input's old value
  // before its own onChange receives the first edit.
  const dirty = useRef(false);
  const [result, setResult] = useState<ApplyResponse>();
  const [review, setReview] = useState<SiteReview>();
  const [saveError, setSaveError] = useState('');
  const [saving, setSaving] = useState(false);
  const form = useSiteForm(props);
  const { blocked, fields } = form;
  const { siteType, address } = fields;

  async function handleSubmit(reviewOnly = false) {
    if (saving || blocked || result) return;
    setSaveError('');
    setSaving(true);
    try {
      const payload = form.buildPayload(review);
      if (editing && !review && (reviewOnly || editing.custom_config)) {
        setReview(await api.post<SiteReview>('/websites/review', payload));
        return;
      }
      const res = await api.post<ApplyResponse>('/websites', payload);
      // A failed first apply can still leave a persisted site. Never submit it as new again.
      if (!res.applied || res.database_created || res.firewall_errors?.length) {
        if (!res.applied)
          toast.error(res.apply_error ? errorMessage(res.apply_error) : t('web.applyError'));
        setResult(res);
        await onSaved();
        return;
      }
      toast.success(t('web.applySuccess'));
      onClose();
      await onSaved();
    } catch (err) {
      setReview(undefined);
      const message =
        editing && err instanceof ApiRequestError && err.status === 409
          ? t('siteReview.conflict')
          : t(reviewOnly ? 'siteReview.failed' : 'web.saveFailed') + ' · ' + errorMessage(err);
      setSaveError(message);
      toast.error(message);
      if (!reviewOnly) await onSaved();
    } finally {
      setSaving(false);
    }
  }

  if (result) {
    const saved = sites.find((site) => site.id === result.id);
    return (
      <SiteSaveResult
        domain={form.domain}
        result={result}
        request={result.database_created ? form.databaseRequest : undefined}
        onClose={onClose}
        loading={saving}
        reload={onSaved}
        edit={saved ? () => onEditSaved(saved) : undefined}
      />
    );
  }

  async function requestClose() {
    if (saving) return;
    if (review) {
      setReview(undefined);
      return;
    }
    if (dirty.current) {
      const ok = await confirm({
        title: t('fs.discard'),
        confirmText: t('common.confirm'),
        destructive: true,
      });
      if (!ok) return;
    }
    onClose();
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) void requestClose();
      }}
    >
      <DialogContent
        drawer
        className="sm:max-w-4xl"
        showCloseButton={!saving}
        aria-describedby={undefined}
      >
        <DialogHeader>
          <DialogTitle>{editing ? t('web.editSite') : t('web.addSite')}</DialogTitle>
        </DialogHeader>
        <form
          className="flex min-h-0 flex-1 flex-col"
          onChangeCapture={() => {
            dirty.current = true;
          }}
          onSubmit={(event) => {
            event.preventDefault();
            submitButton.current?.click();
          }}
        >
          {review && (
            <DialogBody className="flex flex-col">
              <SiteChangeReview review={review} />
            </DialogBody>
          )}
          <DialogBody hidden={!!review}>
            <fieldset disabled={saving} className="min-w-0 space-y-4">
              <SiteFormFields
                fields={fields}
                groups={groups}
                onDirty={() => {
                  dirty.current = true;
                }}
                onSaved={onSaved}
              />
            </fieldset>
          </DialogBody>
          <DialogFooter className="bg-muted/20">
            {blocked && !saving && (
              <p
                role="status"
                className="mr-auto min-w-0 flex-[1_1_12rem] text-xs text-muted-foreground wrap-anywhere"
              >
                {blocked}
              </p>
            )}
            {saveError && !blocked && (
              <p
                role="alert"
                className="max-h-24 w-full overflow-auto text-sm text-destructive wrap-anywhere"
              >
                {saveError}
              </p>
            )}
            <Button
              type="button"
              variant="outline"
              onClick={() => void requestClose()}
              disabled={saving}
            >
              {t(review ? 'siteReview.back' : 'common.cancel')}
            </Button>
            {editing && !review && !editing.custom_config && (
              <AsyncButton
                variant="outline"
                disabled={saving || !!blocked}
                onClick={() => handleSubmit(true)}
              >
                {t('siteReview.open')}
              </AsyncButton>
            )}
            <AsyncButton
              ref={submitButton}
              variant={review?.manual ? 'destructive' : 'default'}
              disabled={saving || !!blocked}
              confirm={
                (!editing?.custom_config || review) && siteType !== 'stream'
                  ? address.confirmStaging
                  : undefined
              }
              onClick={() => handleSubmit()}
            >
              {review
                ? t(review.manual ? 'siteReview.overwrite' : 'wb.saveAndApply')
                : editing?.custom_config
                  ? t('siteReview.open')
                  : editing
                    ? t('common.save')
                    : t('web.addSite')}
            </AsyncButton>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
