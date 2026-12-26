import { useEffect, useState } from 'react';
import { Package } from '@phosphor-icons/react';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/async-button';
import { Badge } from '@/components/ui/badge';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import type { Operation } from '@/lib/docker';

interface ComposeTemplate {
  id: string;
  name: string;
  category: string;
  description: string;
  yaml: string;
}

interface Props {
  open: boolean;
  writable: boolean;
  onClose: () => void;
  submitDockerOp: (op: Operation) => Promise<boolean>;
}

export function ComposeTemplatesDialog({ open, writable, onClose, submitDockerOp }: Props) {
  const { t } = useI18n();
  const [templates, setTemplates] = useState<ComposeTemplate[]>([]);

  useEffect(() => {
    if (!open) return;
    void api
      .get<{ templates: ComposeTemplate[] }>('/containers/templates')
      .then((res) => setTemplates(res.templates || []))
      .catch((e: unknown) => toast.error(errorMessage(e)));
  }, [open]);

  async function applyTemplate(tpl: ComposeTemplate) {
    const ok = await submitDockerOp({
      action: 'compose.save',
      target: tpl.id,
      yaml: tpl.yaml,
    });
    if (ok) onClose();
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[85vh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t('dk.templates')}</DialogTitle>
        </DialogHeader>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {templates.map((tpl) => (
            <div
              key={tpl.id}
              className="flex flex-col justify-between gap-3 rounded-lg border bg-card p-3.5"
            >
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 font-medium">
                    <Package className="size-4 text-primary" />
                    <span>{tpl.name}</span>
                  </div>
                  <Badge variant="secondary" className="text-2xs">
                    {tpl.category}
                  </Badge>
                </div>
                <p className="text-xs text-muted-foreground">{tpl.description}</p>
                <pre className="max-h-28 overflow-auto rounded border bg-muted/40 p-2 font-mono text-[11px]">
                  {tpl.yaml}
                </pre>
              </div>
              <div className="flex justify-end">
                <AsyncButton
                  size="sm"
                  variant="outline"
                  disabled={!writable}
                  onClick={() => applyTemplate(tpl)}
                >
                  {t('dk.useTemplate')}
                </AsyncButton>
              </div>
            </div>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
