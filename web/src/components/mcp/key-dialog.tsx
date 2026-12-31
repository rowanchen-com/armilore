import { useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { CopyButton } from '@/components/common/copy-button';
import { OneTimeSecret } from '@/components/common/one-time-secret';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Spinner } from '@/components/ui/spinner';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import { describeTool, mcpClientConfig, type McpTool } from '@/lib/auth/mcp';
import { cn } from '@/lib/utils';

const operations = new Set(['armilore.apps.operate', 'armilore.backups.create']);

export function McpKeyDialog({
  tools,
  endpoint,
  onClose,
  onChange,
}: {
  tools: McpTool[];
  endpoint: string;
  onClose: () => void;
  onChange: () => void;
}) {
  const { t } = useI18n();
  const [name, setName] = useState('');
  const [days, setDays] = useState('90');
  const [selected, setSelected] = useState(() =>
    tools.filter((tool) => tool.scope === 'read').map((tool) => tool.name),
  );
  const [secret, setSecret] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const presets = [
    { label: 'mcp.presetReadOnly', items: tools.filter((tool) => tool.scope === 'read') },
    {
      label: 'mcp.presetOps',
      items: tools.filter((tool) => tool.scope === 'read' || operations.has(tool.name)),
    },
    { label: 'mcp.presetFull', items: tools },
  ] as const;

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || secret) return;
    if (!name.trim()) return setError(t('mcp.nameRequired'));
    if (!selected.length) return setError(t('mcp.toolsRequired'));
    setSaving(true);
    setError('');
    try {
      const issued = await api.post<{ token: string }>('/mcp/keys', {
        name: name.trim(),
        ttl_days: Number(days),
        tools: selected,
      });
      setSecret(issued.token);
      onChange();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogContent
        drawer
        className="max-w-2xl"
        showCloseButton={!saving}
        allowOutsideInteraction={!secret && !saving}
        onInteractOutside={(event) => {
          if (secret || saving) event.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle>{t('mcp.issueKeyTitle')}</DialogTitle>
          <DialogDescription>{t('mcp.keyOnce')}</DialogDescription>
        </DialogHeader>
        {secret ? (
          <>
            <DialogBody className="space-y-4">
              <OneTimeSecret value={secret} />
              <div className="rounded-md border bg-muted/35 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-medium">{t('mcp.clientConfigTitle')}</span>
                  <CopyButton
                    variant="outline"
                    size="sm"
                    text={mcpClientConfig(endpoint, secret)}
                    showLabel
                    label={t('mcp.copyClientConfig')}
                    onCopyResult={(ok) => {
                      if (ok) toast.success(t('mcp.configCopied'));
                    }}
                  />
                </div>
                <pre className="mt-2 max-h-48 select-all overflow-auto whitespace-pre-wrap break-all rounded-md bg-card p-3 font-mono text-xs">
                  {mcpClientConfig(endpoint, secret)}
                </pre>
              </div>
            </DialogBody>
            <DialogFooter className="bg-muted/20">
              <Button type="button" onClick={onClose}>
                {t('common.close')}
              </Button>
            </DialogFooter>
          </>
        ) : (
          <form className="flex min-h-0 flex-1 flex-col" onSubmit={(event) => void create(event)}>
            <DialogBody>
              <fieldset disabled={saving} className="min-w-0 space-y-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <div className="space-y-1.5 sm:col-span-2">
                  <Label htmlFor="mcp-key-name">{t('mcp.keyName')}</Label>
                  <Input
                    id="mcp-key-name"
                    autoFocus
                    required
                    maxLength={80}
                    autoComplete="off"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder={t('mcp.keyNamePlaceholder')}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="mcp-key-ttl">{t('mcp.ttlLabel')}</Label>
                  <NativeSelect
                    id="mcp-key-ttl"
                    value={days}
                    onChange={(e) => setDays(e.target.value)}
                  >
                    {[7, 30, 90, 365].map((n) => (
                      <NativeSelectOption value={String(n)} key={n}>
                        {n} {t('mcp.days')}
                      </NativeSelectOption>
                    ))}
                  </NativeSelect>
                </div>
              </div>
              <div role="group" aria-label={t('mcp.scopePresets')} className="flex flex-wrap gap-2">
                {presets.map(({ label, items }) => {
                  const active =
                    items.length === selected.length &&
                    items.every((tool) => selected.includes(tool.name));
                  return (
                    <Button
                      key={label}
                      type="button"
                      size="sm"
                      variant={active ? 'secondary' : 'outline'}
                      aria-pressed={active}
                      onClick={() => setSelected(items.map((tool) => tool.name))}
                    >
                      {t(label)}
                    </Button>
                  );
                })}
              </div>
              {(['read', 'write'] as const).map((scope) => {
                const group = tools.filter((tool) => tool.scope === scope);
                const write = scope === 'write';
                return (
                  <fieldset key={scope} className="min-w-0">
                    <legend
                      className={cn(
                        'mb-2 text-xs font-medium',
                        write ? 'text-amber-700 dark:text-amber-300' : 'text-muted-foreground',
                      )}
                    >
                      {t(write ? 'mcp.writeToolsGroup' : 'mcp.readToolsGroup')} (
                      {group.filter((tool) => selected.includes(tool.name)).length}/{group.length})
                    </legend>
                    <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                      {group.map((tool) => {
                        const checked = selected.includes(tool.name);
                        return (
                          <label
                            key={tool.name}
                            className={cn(
                              'flex cursor-pointer items-start gap-2.5 rounded-md border p-2.5 transition-colors',
                              !checked
                                ? 'bg-card hover:bg-muted/40'
                                : write
                                  ? 'border-amber-500/50 bg-amber-500/5'
                                  : 'border-primary/50 bg-primary/5',
                            )}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              className={cn(
                                'mt-0.5',
                                write ? 'accent-amber-500' : 'accent-primary',
                              )}
                              onChange={() =>
                                setSelected((prev) =>
                                  checked
                                    ? prev.filter((n) => n !== tool.name)
                                    : [...prev, tool.name],
                                )
                              }
                            />
                            <span className="min-w-0 text-xs leading-relaxed">
                              <span className="block break-all font-mono font-medium">
                                {tool.name}
                              </span>
                              <span className="text-subtle-foreground">
                                {describeTool(tool, t)}
                              </span>
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  </fieldset>
                );
              })}
              </fieldset>
            </DialogBody>
            {error && (
              <Alert variant="destructive" className="shrink-0 rounded-none border-x-0">
                <AlertDescription role="alert">{error}</AlertDescription>
              </Alert>
            )}
            <DialogFooter className="bg-muted/20">
              <Button type="button" variant="outline" disabled={saving} onClick={onClose}>
                {t('common.cancel')}
              </Button>
              <Button
                type="submit"
                disabled={saving || !name.trim() || !selected.length}
                aria-busy={saving}
              >
                {saving && <Spinner />}
                {t('common.create')}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
