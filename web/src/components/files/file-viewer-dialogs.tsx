import { lazy, Suspense, useEffect } from 'react';
import { DialogPresence, Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { useI18n } from '@/hooks/use-i18n';
import type { SubmittedTask } from '@/lib/tasks/status';
import { ArchiveDialog } from './archive-dialog';
import { fileKind } from './file-kind';
import { FilePreviewDialog } from './file-preview-dialog';
import { TextPreviewDialog } from './text-preview-dialog';
import type { useFileBrowser } from './use-file-browser';

const loadEditor = () =>
  import('./file-editor-dialog').then((m) => ({ default: m.FileEditorDialog }));
const FileEditorDialog = lazy(loadEditor);

export function FileViewerDialogs({
  browser,
  onExtract,
}: {
  browser: ReturnType<typeof useFileBrowser>;
  onExtract: (task: SubmittedTask, directory: string) => void;
}) {
  const { t } = useI18n();
  const {
    directory,
    preview,
    setPreview,
    listView,
    cancelRead,
    editEntry,
    reading,
    editing,
    closeEditor,
    refresh,
  } = browser;

  // Fetch the editor chunk in parallel with the file contents.
  useEffect(() => {
    if (reading) void loadEditor().catch(() => undefined);
  }, [reading]);

  return (
    <>
      <DialogPresence>
        {preview &&
          (fileKind(preview) === 'archive' ? (
            <ArchiveDialog
              key={preview.path}
              entry={preview}
              directory={directory}
              onClose={() => setPreview(null)}
              onQueued={onExtract}
            />
          ) : fileKind(preview) === 'text' ? (
            <TextPreviewDialog
              key={preview.path}
              entry={preview}
              onClose={() => {
                cancelRead();
                setPreview(null);
              }}
              onEdit={(position) => void editEntry(preview, undefined, position)}
              reading={!!reading}
            />
          ) : (
            <FilePreviewDialog
              key={preview.path}
              entry={preview}
              visible={listView.visible}
              onSelect={setPreview}
              onClose={() => setPreview(null)}
            />
          ))}
      </DialogPresence>
      <DialogPresence>
        {editing && (
          <Suspense
            fallback={
              <Dialog open onOpenChange={(open) => !open && closeEditor()}>
                <DialogContent
                  aria-describedby={undefined}
                  className="h-[82dvh] max-w-[1160px] p-0"
                >
                  <DialogTitle className="h-[60px] truncate border-b pl-5 pr-14 text-sm leading-[60px]">
                    {editing.path}
                  </DialogTitle>
                  <p role="status" className="p-5 text-sm text-muted-foreground">
                    {t('common.loading')}
                  </p>
                </DialogContent>
              </Dialog>
            }
          >
            <FileEditorDialog
              files={listView.visible}
              editing={editing}
              onClose={closeEditor}
              onSaved={() => void refresh()}
            />
          </Suspense>
        )}
      </DialogPresence>
    </>
  );
}
