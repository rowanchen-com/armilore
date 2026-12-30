import { useEffect, useState } from 'react';
import { ArrowDown } from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { errorMessage } from '@/lib/api';
import { dockerDetail } from '@/lib/docker/api';
import { available, labels, type Check } from '@/lib/docker/image-check';
import { useI18n } from '@/hooks/use-i18n';
import type { DockerOperationProps } from './use-docker-task';

export type ServiceRecovery = {
  service: string;
  revision: string;
  count: number;
  image: string;
  target: string;
  switching: boolean;
  old_id: string;
  new_id: string;
};

type Preview = { check: Check; count: number; manual?: boolean; revision?: string };
export type ServiceAction =
  | { action: 'compose.rollout'; service: string }
  | {
      action: 'compose.recover' | 'compose.dismiss';
      service: string;
      record: ServiceRecovery;
    };

function ImageLine({ label, image, digest }: { label: string; image?: string; digest?: string }) {
  return (
    <div className="grid gap-1 px-3 py-2 min-w-0">
      <span className="text-muted-foreground text-xs">{label}</span>
      <code className="break-all text-sm font-medium">{image || '—'}</code>
      {digest && <code className="break-all text-xs text-muted-foreground">{digest}</code>}
    </div>
  );
}

export function ComposeRollout({
  project,
  operation,
  edit,
  close,
  submit,
  node,
  pending,
  refresh,
}: DockerOperationProps & {
  project: string;
  operation: ServiceAction;
  edit: () => void;
  refresh: () => void;
}) {
  const { t } = useI18n();
  const { service, action } = operation;
  const [plan, setPlan] = useState<Preview>();
  const [error, setError] = useState('');
  const [typed, setTyped] = useState('');
  const [version, setVersion] = useState(0);
  const record = 'record' in operation ? operation.record : undefined;
  const dismiss = action === 'compose.dismiss';
  useEffect(() => {
    if (record) return;
    const controller = new AbortController();
    const { signal } = controller;
    void dockerDetail<Preview>('compose_rollout', project, node, signal, { service })
      .then((data) => {
        if (!signal.aborted) setPlan(data);
      })
      .catch((err: unknown) => {
        if (!signal.aborted) setError(errorMessage(err));
      });
    return () => controller.abort();
  }, [node, project, record, service, version]);
  const check = plan?.check;
  const revision = record?.revision ?? plan?.revision;
  const name =
    action === 'compose.rollout'
      ? t('containers.rollout')
      : dismiss
        ? t('containers.dismissRecovery')
        : t('containers.recoverService');
  const canEdit = !!(plan?.manual || error);
  const count = record?.count ?? plan?.count;
  const ready = !!revision && typed === service && !pending;
  async function submitPlan() {
    if (!ready) return;
    await submit(
      { action, target: project, value: service, revision, confirm: typed },
      { onQueued: close },
    );
    refresh();
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) close();
      }}
    >
      <DialogContent className="max-w-xl" showCloseButton={!pending}>
        <DialogHeader>
          <DialogTitle>{name}</DialogTitle>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
            <span className="font-medium break-all">
              {[node?.name, project, service].filter(Boolean).join(' / ')}
            </span>
            {check?.platform && <Badge variant="secondary">{check.platform}</Badge>}
            {check && (
              <Badge dot variant={available(check) ? 'default' : 'secondary'}>
                {t(labels[check.state])}
              </Badge>
            )}
          </div>
        </DialogHeader>
        {!plan && !record && !error && (
          <p role="status" className="flex items-center gap-2 py-5 text-muted-foreground text-sm">
            <Spinner />
            {t('containers.checkImages')}
          </p>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive break-words">
            {error}
          </p>
        )}
        {(record || check?.image) && (
          <section className="min-w-0 rounded-lg border">
            <ImageLine
              label={t(record ? 'containers.previousImage' : 'containers.image')}
              image={record?.image ?? check?.image}
              digest={record?.old_id ?? check?.image_id}
            />
            {(record || available(check)) && (
              <>
                <div className="flex items-center px-3 gap-2 text-muted-foreground">
                  <ArrowDown size={15} />
                  <span className="h-px flex-1 bg-border" />
                </div>
                <ImageLine
                  label={t('containers.newImage')}
                  image={record?.target ?? check?.target}
                  digest={record?.new_id ?? check?.fingerprint?.manifest}
                />
              </>
            )}
          </section>
        )}
        {check?.tag_only && (
          <span className="text-xs text-muted-foreground">{t('containers.checkTagOnly')}</span>
        )}
        {plan?.manual && (
          <p className="text-sm text-muted-foreground">{t('containers.manualImageEdit')}</p>
        )}
        {revision && (
          <>
            <p className="border-l-2 border-amber-500 pl-3 text-sm leading-relaxed">
              {t(
                dismiss
                  ? 'containers.dismissHint'
                  : record
                    ? record.switching
                      ? 'containers.recoverHint'
                      : 'containers.recoverStaged'
                    : 'containers.rolloutHint',
                { count: count ?? 0 },
              )}
            </p>
            <label className="grid gap-2 text-sm">
              <span>{t('containers.confirmService', { service })}</span>
              <Input
                value={typed}
                autoComplete="off"
                spellCheck={false}
                disabled={pending}
                onChange={(e) => setTyped(e.target.value)}
                placeholder={service}
              />
            </label>
          </>
        )}
        <DialogFooter className="flex-wrap">
          <Button variant="outline" onClick={close} disabled={pending}>
            {t('common.cancel')}
          </Button>
          {!record && (plan || error) && (
            <Button
              variant="ghost"
              disabled={pending}
              onClick={() => {
                setPlan(undefined);
                setTyped('');
                setError('');
                setVersion((v) => v + 1);
              }}
            >
              {t('common.refresh')}
            </Button>
          )}
          {canEdit && (
            <Button disabled={pending} onClick={edit}>
              {t('containers.editProject')}
            </Button>
          )}
          {revision && (
            <Button
              variant={dismiss ? 'destructive' : 'default'}
              disabled={!ready}
              onClick={() => void submitPlan()}
            >
              {pending && <Spinner />}
              {name}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
