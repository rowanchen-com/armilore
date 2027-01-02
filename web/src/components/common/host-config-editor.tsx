import { useState } from 'react';
import { toast } from 'sonner';
import { AsyncButton } from '@/components/common/async-button';
import {
  Dialog,
  DialogPresence,
  DialogContent,
  DialogBody,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { useConfirm } from '@/hooks/use-confirm';
import { useI18n } from '@/hooks/use-i18n';
import { api } from '@/lib/api';

const paths = {
  sshd: '/etc/ssh/sshd_config',
  jail: '/etc/fail2ban/jail.local',
  hosts: '/etc/hosts',
  dns: '/etc/resolv.conf',
};
type Doc = { text: string; revision: string };
export function HostConfigEditor({
  kind,
  updated,
  disabled,
}: {
  kind: keyof typeof paths;
  updated?: () => void;
  disabled?: boolean;
}) {
  const { t } = useI18n();
  const confirm = useConfirm();
  const [doc, setDoc] = useState<Doc>();
  const [text, setText] = useState('');
  const [saving, setSaving] = useState(false);
  const title = paths[kind];
  const lines = text.split('\n');
  async function close() {
    if (
      !saving &&
      (doc?.text === text || (await confirm({ title: t('fs.discard'), destructive: true })))
    )
      setDoc(undefined);
  }
  return (
    <>
      <AsyncButton
        variant="outline"
        size="sm"
        disabled={disabled}
        onClick={async () => {
          const result = await api.post<Doc>('/toolbox/config', { kind });
          setDoc(result);
          setText(result.text);
        }}
      >
        {title}
      </AsyncButton>
      <DialogPresence>
        {doc && (
          <Dialog
            open
            onOpenChange={(v) => {
              if (!v) void close();
            }}
          >
            <DialogContent drawer showCloseButton={!saving} className="sm:max-w-3xl">
              <DialogHeader>
                <DialogTitle>{title}</DialogTitle>
              </DialogHeader>
              <DialogBody>
                {(kind === 'hosts' || kind === 'dns') && (
                  <div className="space-y-2 pb-4">
                    {lines.map((line, i) => {
                      const values = line.trim().split(/\s+/);
                      if (
                        !line.trim() ||
                        line.trim().startsWith('#') ||
                        (kind === 'dns' && values[0] !== 'nameserver')
                      )
                        return null;
                      const replace = (value: string) =>
                        setText(lines.map((l, n) => (n === i ? value : l)).join('\n'));
                      return (
                        <div key={i} className="flex items-center gap-2">
                          {kind === 'hosts' && (
                            <Input
                              aria-label="IP"
                              className="w-40"
                              value={values[0]}
                              onChange={(e) =>
                                replace(e.target.value + ' ' + values.slice(1).join(' '))
                              }
                            />
                          )}
                          <Input
                            aria-label={title}
                            value={line.trimStart().replace(/^\S+\s*/, '')}
                            onChange={(e) => replace(values[0] + ' ' + e.target.value)}
                          />
                          <Button size="sm" variant="ghost" onClick={() => replace('')}>
                            {t('common.delete')}
                          </Button>
                        </div>
                      );
                    })}
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        setText(
                          text.trimEnd() + '\n' + (kind === 'dns' ? 'nameserver ' : '127.0.0.1 '),
                        )
                      }
                    >
                      {t('common.create')}
                    </Button>
                  </div>
                )}
                <Textarea
                  aria-label={title}
                  className="min-h-96 font-mono"
                  spellCheck={false}
                  value={text}
                  disabled={saving}
                  onChange={(e) => setText(e.target.value)}
                />
              </DialogBody>
              <DialogFooter>
                <AsyncButton
                  disabled={saving || doc.text === text}
                  confirm={{ title: t('common.save') + ' · ' + title, destructive: true }}
                  onClick={async () => {
                    setSaving(true);
                    try {
                      await api.post('/toolbox/config', { kind, revision: doc.revision, text });
                      toast.success(t('common.actionCompleted'));
                      setDoc(undefined);
                      updated?.();
                    } finally {
                      setSaving(false);
                    }
                  }}
                >
                  {t('common.save')}
                </AsyncButton>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        )}
      </DialogPresence>
    </>
  );
}
