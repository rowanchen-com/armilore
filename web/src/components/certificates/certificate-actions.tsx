import { useState } from 'react';
import { DotsThree, Globe, PencilSimple, Trash } from '@phosphor-icons/react';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/common/async-button';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Switch } from '@/components/ui/switch';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useConfirm } from '@/hooks/use-confirm';
import { useI18n } from '@/hooks/use-i18n';
import { errorMessage } from '@/lib/api';
import { saveRenewal } from './acme';
import { applyPanel, canApplyPanel, downloadCertificate } from './certificate';
import type { CertificateRow, Editor, Management } from './certificate-rows';

interface Props {
  item: CertificateRow;
  admin?: Management;
  reload: () => Promise<void>;
}

export function RenewalSwitch({ item, admin, reload }: Props) {
  const { t } = useI18n();
  const [saving, setSaving] = useState(false);
  const { order, cert } = item;
  const disabled =
    !admin || !order || item.busy || saving || order.challenge_type === 'manual_dns01';
  const hint =
    order?.challenge_type === 'manual_dns01'
      ? t('acme.dnsInstructions')
      : !admin
        ? t('auth.adminRequired')
        : item.busy
          ? t('cert.orderBusy')
          : !order
            ? t(item.source === 'acme' && cert?.bound_acme ? 'common.loading' : 'cert.renewHint')
            : t('acme.autoRenew');
  async function toggle(checked: boolean) {
    if (disabled || !order) return;
    setSaving(true);
    try {
      await saveRenewal(order, checked);
      toast.success(t('acme.saved'));
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      await reload();
      setSaving(false);
    }
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="inline-flex" tabIndex={disabled ? 0 : undefined}>
          <Switch
            size="sm"
            className="disabled:pointer-events-none"
            checked={order?.auto_renew ?? cert?.auto_renew ?? false}
            disabled={disabled}
            aria-label={t('acme.autoRenew') + ' · ' + item.primary}
            onCheckedChange={(checked) => void toggle(checked)}
          />
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-72">{hint}</TooltipContent>
    </Tooltip>
  );
}

export function CertificateActions({
  item,
  elapsed,
  admin,
  reload,
  onDetail,
  onEdit,
  onDelete,
}: Props & {
  elapsed: number;
  onDetail: () => void;
  onEdit: (editor: Editor) => void;
  onDelete: () => Promise<void>;
}) {
  const { t } = useI18n();
  const confirm = useConfirm();
  const [working, setWorking] = useState(false);
  const { cert, order, primary, busy } = item;
  const retry = order?.status === 'deploy_error' && order.can_deploy;
  const canBind =
    item.valid &&
    !busy &&
    (order
      ? order.status !== 'waiting_dns' && order.can_deploy && !order.pending_sites.length
      : !cert?.bound_acme);
  async function change(action: 'apply' | 'delete') {
    if (!cert || working) return;
    const deleting = action === 'delete';
    const ok = await confirm(
      deleting
        ? {
            title: t('web.certDeleteTitle', { name: primary }),
            description: t(order ? 'cert.deleteOrder' : 'web.certDeleteDesc'),
            confirmText: t('common.delete'),
            destructive: true,
          }
        : {
            title: t('cert.applyPanel') + ' · ' + primary,
            description: t('cert.applyHint'),
          },
    );
    if (!ok) return;
    setWorking(true);
    try {
      if (deleting) {
        await onDelete();
      } else {
        const result = await applyPanel(cert.id, cert.fingerprint);
        toast.success(t(result.applied ? 'set.certApplied' : 'set.certStored'));
      }
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      if (!deleting) await reload();
      setWorking(false);
    }
  }
  return (
    <div className="inline-flex items-center gap-0.5 [&>button]:px-2">
      {cert && (
        <Button variant="link" size="sm" onClick={onDetail}>
          {t('cert.details')}
        </Button>
      )}
      {admin && (
        <>
          {cert && (
            <AsyncButton
              size="sm"
              variant="link"
              confirm={{
                title: t('cert.zip') + ' · ' + primary,
                description: t('cert.exportHint'),
              }}
              onClick={() => downloadCertificate(cert)}
            >
              {t('fs.download')}
            </AsyncButton>
          )}
          {cert?.source === 'manual' && (
            <Button size="sm" variant="link" onClick={() => onEdit({ mode: 'upload', cert })}>
              {t('cert.updateShort')}
            </Button>
          )}
          {order ? (
            <AsyncButton
              size="sm"
              variant="link"
              disabled={busy}
              onClick={() => admin.start(order, retry ? 'deploy' : 'renew')}
            >
              {t(
                order.status === 'waiting_dns'
                  ? 'acme.verifyDns'
                  : retry
                    ? 'acme.deploy'
                    : cert
                      ? 'acme.renew'
                      : 'acme.firstIssue',
              )}
            </AsyncButton>
          ) : (
            cert?.source === 'acme' && (
              <Button
                size="sm"
                variant="link"
                disabled={cert.bound_acme}
                onClick={() => admin.create(cert.domains)}
              >
                {t('acme.firstIssue')}
              </Button>
            )
          )}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                disabled={working}
                title={t('common.moreActions')}
                aria-label={t('common.moreActions') + ' · ' + primary}
              >
                <DotsThree weight="bold" className="size-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {cert && (
                <>
                  <DropdownMenuItem onSelect={() => onEdit({ mode: 'note', cert })}>
                    <PencilSimple />
                    {t('cert.editNote')}
                  </DropdownMenuItem>
                  <DropdownMenuItem disabled={!canBind} onSelect={() => admin.bind(order ?? cert)}>
                    <Globe />
                    {t('cert.bind')}
                  </DropdownMenuItem>
                  {canApplyPanel(cert, elapsed) && (
                    <DropdownMenuItem disabled={busy} onSelect={() => void change('apply')}>
                      {t('cert.applyPanel')}
                    </DropdownMenuItem>
                  )}
                </>
              )}
              {order && (
                <DropdownMenuItem
                  disabled={busy || order.challenge_type === 'manual_dns01'}
                  onSelect={() => admin.policy(order)}
                >
                  {t('acme.policy')}
                </DropdownMenuItem>
              )}
              {!cert && (
                <DropdownMenuItem onSelect={() => admin.manage(order)}>
                  {t('acme.orders')}
                </DropdownMenuItem>
              )}
              {cert?.source === 'self_signed' && (
                <DropdownMenuItem onSelect={() => onEdit({ mode: 'self_signed', cert })}>
                  {t('cert.reissue')}
                </DropdownMenuItem>
              )}
              {cert && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    variant="destructive"
                    disabled={item.inUse}
                    onSelect={() => void change('delete')}
                  >
                    <Trash />
                    {t('common.delete')}
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </>
      )}
    </div>
  );
}
