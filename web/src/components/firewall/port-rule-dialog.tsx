import { useId, useRef, useState } from 'react';
import { toast } from 'sonner';
import { AsyncButton } from '@/components/common/async-button';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/hooks/use-i18n';
import { api } from '@/lib/api';
import { cn } from '@/lib/utils';
import type { FirewallData } from './use-firewall';
import type { FirewallTabProps } from './use-firewall-tab';

const PORT_PRESETS = [
  { port: '80', protocol: 'tcp' as const, comment: 'HTTP' },
  { port: '443', protocol: 'tcp' as const, comment: 'HTTPS' },
  { port: '3306', protocol: 'tcp' as const, comment: 'MySQL / MariaDB' },
  { port: '5432', protocol: 'tcp' as const, comment: 'PostgreSQL' },
  { port: '6379', protocol: 'tcp' as const, comment: 'Redis' },
];

export function PortRuleDialog({
  data,
  disabled,
  change,
  onClose,
}: Pick<FirewallTabProps, 'disabled' | 'change'> & {
  data: FirewallData;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const fieldId = useId();
  const submitButton = useRef<HTMLButtonElement>(null);
  const presets = [
    ...data.ssh_ports.map((port) => ({
      port: String(port),
      protocol: 'tcp' as const,
      comment: 'SSH',
    })),
    ...data.panel_ports.map((port) => ({
      port: String(port),
      protocol: 'tcp' as const,
      comment: t('fw.panelPort'),
    })),
    ...PORT_PRESETS,
  ].filter((item, index, all) => all.findIndex((p) => p.port === item.port) === index);
  const [port, setPort] = useState('');
  const [protocol, setProtocol] = useState<'tcp' | 'udp' | 'any'>('tcp');
  const [action, setAction] = useState<'allow' | 'deny'>('allow');
  const [source, setSource] = useState('0.0.0.0/0');
  const [comment, setComment] = useState('');

  async function handleCreateRule() {
    await change(async () => {
      await api.post('/firewall/rules', {
        port: port.trim(),
        protocol,
        action,
        source: source.trim() || '0.0.0.0/0',
        comment: comment.trim(),
      });
      toast.success(t('fw.ruleCreated'));
      onClose();
    });
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('fw.addRuleTitle')}</DialogTitle>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            submitButton.current?.click();
          }}
        >
        <div className="space-y-4">
          {/* Common Port Presets */}
          <div className="space-y-1.5">
            <Label className="text-sm font-medium text-foreground">{t('fw.presets')}</Label>
            <div className="flex flex-wrap gap-1.5">
              {presets.map((preset) => (
                <button
                  key={preset.port}
                  aria-pressed={port === preset.port && protocol === preset.protocol}
                  type="button"
                  onClick={() => {
                    setPort(preset.port);
                    setProtocol(preset.protocol);
                    setComment(preset.comment);
                  }}
                  className={cn(
                    'cursor-pointer rounded-md border px-2.5 py-1 font-mono text-xs transition-colors',
                    port === preset.port && protocol === preset.protocol
                      ? 'border-primary bg-primary/10 text-primary'
                      : 'border-border bg-card text-muted-foreground hover:border-border-strong hover:text-foreground',
                  )}
                >
                  {preset.port} {preset.comment}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor={`${fieldId}-port`} className="text-xs font-medium">
                {t('fw.portLabel')}
              </Label>
              <Input
                id={`${fieldId}-port`}
                autoFocus
                value={port}
                onChange={(e) => setPort(e.target.value)}
                placeholder={t('fw.portPlaceholder')}
                className="font-mono"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`${fieldId}-protocol`} className="text-xs font-medium">
                {t('common.protocol')}
              </Label>
              <NativeSelect
                id={`${fieldId}-protocol`}
                value={protocol}
                onChange={(e) => setProtocol(e.target.value as 'tcp' | 'udp' | 'any')}
              >
                <NativeSelectOption value="tcp">TCP</NativeSelectOption>
                <NativeSelectOption value="udp">UDP</NativeSelectOption>
                <NativeSelectOption value="any">TCP / UDP</NativeSelectOption>
              </NativeSelect>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label className="text-xs font-medium">{t('fw.policy')}</Label>
              <div className="grid h-control grid-cols-2 gap-1 rounded-[7px] border border-border bg-muted/60 p-[3px]">
                <button
                  type="button"
                  aria-pressed={action === 'allow'}
                  onClick={() => setAction('allow')}
                  className={cn(
                    'cursor-pointer rounded-[5px] px-3 text-xs font-medium transition-colors',
                    action === 'allow'
                      ? 'bg-card text-success shadow-xs'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  {t('fw.allow')}
                </button>
                <button
                  type="button"
                  aria-pressed={action === 'deny'}
                  onClick={() => setAction('deny')}
                  className={cn(
                    'cursor-pointer rounded-[5px] px-3 text-xs font-medium transition-colors',
                    action === 'deny'
                      ? 'bg-card text-destructive shadow-xs'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  {t('fw.deny')}
                </button>
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`${fieldId}-source`} className="text-xs font-medium">
                {t('fw.source')}
              </Label>
              <Input
                id={`${fieldId}-source`}
                value={source}
                onChange={(e) => setSource(e.target.value)}
                placeholder="0.0.0.0/0"
                className="font-mono"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor={`${fieldId}-comment`} className="text-xs font-medium">
              {t('fw.comment')}
            </Label>
            <Input
              id={`${fieldId}-comment`}
              maxLength={120}
              value={comment}
              onChange={(e) => setComment(e.target.value)}
              placeholder={t('fw.commentPlaceholder')}
            />
          </div>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onClose()}>
            {t('common.cancel')}
          </Button>
          <AsyncButton
            ref={submitButton}
            disabled={disabled || !port.trim()}
            confirm={
              action === 'deny'
                ? {
                    title: t('fw.denyTitle', { port }),
                    description: t('fw.denyWarning'),
                    destructive: true,
                  }
                : undefined
            }
            onClick={handleCreateRule}
          >
            {t('common.create')}
          </AsyncButton>
        </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
