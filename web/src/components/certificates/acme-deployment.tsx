import { useState } from 'react';
import { AsyncButton } from '@/components/common/async-button';
import { NativeInput } from '@/components/ui/native-input';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useI18n } from '@/hooks/use-i18n';
import type { Website } from '@/components/websites/types';
import { namesOf, useDeployment } from './acme';

export function DeploymentPicker({
  sites,
  selected,
  issued = false,
  onChange,
}: {
  sites: Website[];
  selected: Website[];
  issued?: boolean;
  onChange: (sites: Website[]) => void;
}) {
  const { t } = useI18n();
  const [query, setQuery] = useState('');
  const term = query.trim().toLowerCase();
  const visible = sites.filter(
    (s) => !term || [s.name, s.remark, ...namesOf(s)].some((v) => v.toLowerCase().includes(term)),
  );
  return (
    <details open={issued || undefined} className="rounded-md border px-3 py-2">
      <summary className="cursor-pointer text-sm font-medium">
        {t(issued ? 'cert.bind' : 'acme.chooseSites')}{' '}
        <span className="text-muted-foreground">· {selected.length}</span>
      </summary>
      <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
        {t(issued ? 'acme.eligibleSites' : 'acme.chooseHint')}
      </p>
      {sites.length > 5 && (
        <Input
          type="search"
          className="mt-2"
          placeholder={t('web.filter')}
          aria-label={t('web.filter')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      )}
      <div className="mt-1 max-h-40 divide-y overflow-y-auto">
        {visible.map((site) => {
          const checked = selected.some((s) => s.id === site.id);
          return (
            <label
              key={site.id}
              className="flex cursor-pointer items-start gap-2 py-2 text-sm hover:bg-muted/50"
            >
              <NativeInput
                type="checkbox"
                className="mt-1 shrink-0"
                checked={checked}
                disabled={!checked && selected.length >= 32}
                onChange={() =>
                  onChange(checked ? selected.filter((s) => s.id !== site.id) : [...selected, site])
                }
              />
              <span className="min-w-0 flex-1 wrap-anywhere">
                {site.primary_domain}
                {!!site.spec?.aliases?.length && (
                  <span className="block text-xs text-muted-foreground">
                    {site.spec.aliases.join(', ')}
                  </span>
                )}
              </span>
              {site.spec?.certificate_id && (
                <span className="text-xs text-muted-foreground">
                  TLS #{site.spec.certificate_id}
                </span>
              )}
            </label>
          );
        })}
        {!visible.length && (
          <p className="py-2 text-xs text-muted-foreground">{t('acme.noEligible')}</p>
        )}
      </div>
    </details>
  );
}

export function DeploymentDialog({
  sites,
  order,
  onClose,
  onDeploy,
}: {
  sites: Website[];
  order: { certificate_id: number; domains: string[]; staging: boolean };
  onClose: () => void;
  onDeploy: (sites: Website[]) => Promise<void>;
}) {
  const { t } = useI18n();
  const { candidates, selected, setSelected, confirmReplace } = useDeployment(
    sites,
    order.staging,
    order,
  );
  const [saving, setSaving] = useState(false);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {t('cert.bind')} · #{order.certificate_id}
          </DialogTitle>
        </DialogHeader>
        <p className="mb-3 text-sm wrap-anywhere">{order.domains.join(', ')}</p>
        {order.staging && <p className="mb-2 text-xs text-destructive">{t('cert.stagingHint')}</p>}
        <fieldset disabled={saving} className="min-w-0">
          <DeploymentPicker sites={candidates} selected={selected} onChange={setSelected} issued />
        </fieldset>
        {selected.length > 0 && (
          <p className="mt-2 text-xs wrap-anywhere">
            {selected.map((s) => s.primary_domain).join(', ')}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" disabled={saving} onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <AsyncButton
            confirm={confirmReplace}
            disabled={saving || !selected.length || selected.length > 32}
            onClick={async () => {
              setSaving(true);
              try {
                await onDeploy(selected);
                onClose();
              } finally {
                setSaving(false);
              }
            }}
          >
            {t('cert.bind')}
          </AsyncButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
