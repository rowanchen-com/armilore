import { lazy, Suspense, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  DialogPresence,
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useConfirm } from '@/hooks/use-confirm';
import { useI18n } from '@/hooks/use-i18n';
import { api, apiRequest, errorMessage } from '@/lib/api';

const ConfigEditor = lazy(() => import('@/components/common/config-editor'));
const path = '/websites/default-pages';
const names = { static: 'index.html', php: 'index.php', not_found: '404.html' };
type Page = { name: keyof typeof names; content: string; builtin: string };

export function SiteDefaultPages() {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="outline" onClick={() => setOpen(true)}>
        {t('web.defaultPages')}
      </Button>
      <DialogPresence>
        {open && <PageEditor close={() => setOpen(false)} />}
      </DialogPresence>
    </>
  );
}

function PageEditor({ close }: { close: () => void }) {
  const { t } = useI18n();
  const confirm = useConfirm();
  const [pages, setPages] = useState<Page[]>([]);
  const [drafts, setDrafts] = useState<Partial<Record<Page['name'], string>>>({});
  const [selected, setSelected] = useState('static');
  const [saving, setSaving] = useState(false);
  const [issue, setIssue] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [reset, setReset] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    apiRequest<Page[]>(path, { signal, silent: true })
      .then((items) => {
        if (!signal.aborted) setPages(items);
      })
      .catch((error) => {
        if (!signal.aborted) setIssue(errorMessage(error));
      });
    return () => controller.abort();
  }, [attempt]);

  const page = pages.find((item) => item.name === selected);
  const content = (item: Page) => drafts[item.name] ?? item.content;
  const dirty = (item: Page) => content(item) !== item.content;
  function edit(item: Page, value: string) {
    setDrafts((previous) => ({ ...previous, [item.name]: value }));
  }
  async function dismiss() {
    if (saving) return;
    if (
      pages.some(dirty) &&
      !(await confirm({
        title: t('fs.discard'),
        confirmText: t('fs.discardConfirm'),
        destructive: true,
      }))
    )
      return;
    close();
  }
  async function save() {
    if (!page || saving) return;
    const value = content(page);
    if (!value.trim() || new TextEncoder().encode(value).length > 256 * 1024) {
      toast.error(t('web.pageSize'));
      return;
    }
    setSaving(true);
    try {
      await api.put(path, { name: page.name, content: value });
      setPages((items) =>
        items.map((item) => (item.name === page.name ? { ...item, content: value } : item)),
      );
      toast.success(t('web.pageSaved', { file: names[page.name] }));
    } catch (error) {
      toast.error(errorMessage(error));
    } finally {
      setSaving(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(value) => {
        if (!value) void dismiss();
      }}
    >
      <DialogContent drawer className="max-w-[54rem]">
        <DialogHeader>
          <DialogTitle>{t('web.defaultPages')}</DialogTitle>
          <DialogDescription>{t('web.defaultPagesHint')}</DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-4" inert={saving} aria-busy={saving}>
          {issue ? (
            <div role="alert" className="space-y-3">
              <p className="text-sm text-destructive">{issue}</p>
              <Button
                variant="outline"
                onClick={() => {
                  setIssue('');
                  setAttempt((value) => value + 1);
                }}
              >
                {t('common.refresh')}
              </Button>
            </div>
          ) : page ? (
            <>
              <Tabs value={selected} onValueChange={setSelected}>
                <TabsList className="max-w-full">
                  {pages.map((item) => (
                    <TabsTrigger
                      className="max-sm:px-1.5 max-sm:text-xs"
                      key={item.name}
                      value={item.name}
                    >
                      {names[item.name]}
                      {dirty(item) && ' *'}
                    </TabsTrigger>
                  ))}
                </TabsList>
              </Tabs>
              <Suspense fallback={<p>{t('common.loading')}</p>}>
                <ConfigEditor
                  key={page.name + reset}
                  syntax="plain"
                  className="flex-1 [&_.cm-line]:wrap-anywhere [&_.cm-line]:whitespace-pre-wrap"
                  initial={content(page)}
                  onChange={(value) => edit(page, value)}
                />
              </Suspense>
            </>
          ) : (
            <p>{t('common.loading')}</p>
          )}
        </DialogBody>
        <DialogFooter>
          {page && (
            <Button
              className="sm:mr-auto"
              variant="outline"
              disabled={saving || content(page) === page.builtin}
              onClick={() => {
                edit(page, page.builtin);
                setReset((value) => value + 1);
              }}
            >
              {t('web.pageReset')}
            </Button>
          )}
          <Button variant="outline" disabled={saving} onClick={() => void dismiss()}>
            {t('common.close')}
          </Button>
          <Button disabled={!page || !dirty(page) || saving} onClick={() => void save()}>
            {t('common.save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
