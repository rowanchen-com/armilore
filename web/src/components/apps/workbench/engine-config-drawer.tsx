import { useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogBody,
} from '@/components/ui/dialog';
import { ConfigEditorLoading } from '@/components/common/config-editor-loading';
import { Button } from '@/components/ui/button';
import { useConfirm } from '@/hooks/use-confirm';
import { useI18n } from '@/hooks/use-i18n';
import { WorkbenchConfigTab } from './config-tab';
import { ConfigurationReview } from './configuration-review';
import { useConfiguration } from './use-configuration';

export function EngineConfigDrawer({
  engine,
  onClose,
}: {
  engine: { install_id: number; version: string; name: string };
  onClose: () => void;
}) {
  const { t } = useI18n();
  const confirm = useConfirm();
  const editor = useConfiguration({ ...engine, deep_manage: true });
  const [target, setTarget] = useState<'primary' | 'secondary'>('primary');
  async function leave(action: () => void) {
    if (editor.savingConfig) return;
    if (
      (editor.primaryChanged || editor.secondaryChanged) &&
      !(await confirm({ title: t('fs.discard'), destructive: true }))
    )
      return;
    action();
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) void leave(onClose);
      }}
    >
      <DialogContent drawer className="sm:max-w-5xl" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>
            {engine.name} · {t('web.engineConfigure')}
          </DialogTitle>
        </DialogHeader>
        <DialogBody className="space-y-3">
          {editor.error && (
            <div
              role="alert"
              className="flex items-center justify-between gap-2 text-sm text-destructive"
            >
              {editor.error}
              <Button variant="outline" size="sm" onClick={() => void leave(editor.reload)}>
                {t('common.refresh')}
              </Button>
            </div>
          )}
          {editor.loadingProfile && !editor.profile ? (
            <ConfigEditorLoading />
          ) : (
            editor.profile && (
              <>
                <ConfigurationReview editor={editor} />
                <WorkbenchConfigTab
                  profile={editor.profile}
                  configTarget={target}
                  rawPrimary={editor.rawPrimary}
                  rawSecondary={editor.rawSecondary}
                  isAdmin
                  savingConfig={editor.savingConfig || !!editor.latest}
                  onTargetChange={setTarget}
                  onChangeContent={
                    target === 'secondary' ? editor.setRawSecondary : editor.setRawPrimary
                  }
                  onReload={() => void leave(editor.reload)}
                  onSave={() => void editor.save('config')}
                />
              </>
            )
          )}
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
