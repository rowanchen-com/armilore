import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogDescription,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { AsyncButton } from '@/components/common/async-button';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/hooks/use-i18n';
import { useConfirm } from '@/hooks/use-confirm';
import { errorMessage } from '@/lib/api';
import { agentCall, type AgentTarget } from '@/lib/agent-target';

export type FileSelection = { path: string; kind: 'edit' | 'create' | 'mkdir' };
interface Document {
  content: string;
  revision: string;
  previous: string | null;
}

export function AgentFileDialog({
  node,
  selection,
  close,
  done,
}: {
  node: AgentTarget;
  selection: FileSelection;
  close: () => void;
  done: () => void;
}) {
  const { t } = useI18n();
  const confirm = useConfirm();
  const { kind, path } = selection;
  const { id, binding, name: nodeName, agent_ready } = node;
  const editing = kind === 'edit';
  const [name, setName] = useState('');
  const [document, setDocument] = useState<Document>();
  const [draft, setDraft] = useState('');
  const [failure, setFailure] = useState('');
  const [saving, setSaving] = useState(false);
  const changed = editing ? !!document && draft !== document.content : !!(draft || name);
  const target = editing ? path : path + '/' + name.trim();
  const bytes = new TextEncoder().encode(draft).length;
  const eligible = !saving && bytes <= 524288 && (editing ? !!document && changed : !!name.trim());

  useEffect(() => {
    if (!editing) return;
    let live = true;
    void agentCall<Document>({ id, binding, name: nodeName, agent_ready }, 'files.read', { path })
      .then((doc) => {
        if (live) {
          setDocument(doc);
          setDraft(doc.content);
        }
      })
      .catch((e: unknown) => {
        if (live) setFailure(errorMessage(e));
      });
    return () => {
      live = false;
    };
  }, [editing, id, binding, nodeName, agent_ready, path]);

  async function dismiss() {
    if (saving) return;
    if (
      !changed ||
      (await confirm({ title: t('fs.discard'), description: target, destructive: true }))
    )
      close();
  }
  async function submit(restore = false) {
    if (saving) return;
    if (
      !editing &&
      (!name.trim() ||
        ['.', '..'].includes(name.trim()) ||
        name.includes('/') ||
        name.includes('\\'))
    ) {
      toast.error(t('fs.invalid'));
      return;
    }
    setSaving(true);
    try {
      if (restore) {
        await agentCall(
          node,
          'files.restore',
          { path, revision: document?.revision, previous: document?.previous },
          false,
        );
      } else {
        const method = editing ? 'files.save' : kind === 'create' ? 'files.create' : 'files.mkdir';
        await agentCall(
          node,
          method,
          { path: target, content: draft, revision: document?.revision },
          false,
        );
      }
      toast.success(t('common.actionCompleted'));
      done();
    } catch (e) {
      setFailure(errorMessage(e));
    } finally {
      setSaving(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) void dismiss();
      }}
    >
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle>
            {node.name} · {t(editing ? 'common.edit' : kind === 'mkdir' ? 'fs.mkdir' : 'fs.create')}
          </DialogTitle>
          <DialogDescription className="font-mono break-all">{path}</DialogDescription>
        </DialogHeader>
        {!editing && (
          <Input
            value={name}
            autoFocus
            placeholder={t('fs.namePlaceholder')}
            onChange={(e) => setName(e.target.value)}
          />
        )}
        {editing && !document && !failure && (
          <p className="text-sm text-muted-foreground">{t('common.loading')}</p>
        )}
        {kind !== 'mkdir' && (!editing || document) && (
          <>
            <Textarea
              spellCheck={false}
              value={draft}
              className="max-h-[53vh] min-h-64 resize-y font-mono text-xs"
              onChange={(e) => setDraft(e.target.value)}
              readOnly={saving}
            />
            <span
              className={
                bytes > 524288 ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'
              }
            >
              UTF-8 · {Math.ceil(bytes / 1024)} / 512 KiB
            </span>
          </>
        )}
        {failure && (
          <p role="alert" className="text-xs break-all text-destructive">
            {failure}
          </p>
        )}
        <DialogFooter>
          {document?.previous && (
            <AsyncButton
              variant="outline"
              className="mr-auto"
              disabled={saving || changed}
              confirm={{ title: t('agx.undoFile'), description: target, destructive: true }}
              onClick={() => submit(true)}
            >
              {t('agx.undoFile')}
            </AsyncButton>
          )}
          <Button variant="outline" disabled={saving} onClick={() => void dismiss()}>
            {t('common.cancel')}
          </Button>
          <AsyncButton disabled={!eligible} onClick={() => submit()}>
            {t(editing ? 'common.save' : 'common.create')}
          </AsyncButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
