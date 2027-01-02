import { useEffect, useState } from 'react';
import { DownloadSimple, Files, Plus, Trash, UploadSimple } from '@phosphor-icons/react';
import { toast } from 'sonner';
import { AsyncButton } from '@/components/common/async-button';
import { SearchField } from '@/components/common/search-field';
import { TablePagination } from '@/components/common/table-pagination';
import { NativeInput } from '@/components/ui/native-input';
import { Button } from '@/components/ui/button';
import { DialogPresence } from '@/components/ui/dialog';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useI18n } from '@/hooks/use-i18n';
import { useTablePage } from '@/hooks/use-table-page';
import { api } from '@/lib/api';
import { formatTimestamp } from '@/lib/format';
import { ComposeTemplateDialog, ComposeTemplateImport } from './compose-template-dialog';
import { templatePath, useComposeTemplates, type ComposeTemplate } from './use-compose-templates';

interface Props {
  pending: boolean;
  revision: number;
  onLoadingChange: (loading: boolean) => void;
  onSavingChange: (saving: boolean) => void;
  onSelect: (template: ComposeTemplate) => void;
}

type DialogState =
  | { mode: 'import' }
  | { mode: 'create'; item?: never }
  | { mode: 'edit' | 'preview'; item: ComposeTemplate };

function exportTemplates(items: ComposeTemplate[], yaml = false) {
  const data = items.map(({ name, description, content }) => ({ name, description, content }));
  const file = yaml
    ? new Blob([data[0].content], { type: 'application/yaml' })
    : new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(file);
  link.download = yaml
    ? data[0].name.replace(/[^\p{L}\p{N}_.-]/gu, '_') + '.yaml'
    : 'compose-templates.json';
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

export function ComposeTemplatesTab({
  pending,
  onSelect,
  revision,
  onLoadingChange,
  onSavingChange,
}: Props) {
  const { t } = useI18n();
  const { templates, loading, loadError, refresh } = useComposeTemplates(revision);
  const [dialog, setDialog] = useState<DialogState>();
  const [checked, setChecked] = useState(new Set<number>());
  const [search, setSearch] = useState('');
  useEffect(() => {
    onLoadingChange(loading);
    return () => onLoadingChange(false);
  }, [loading, onLoadingChange]);

  const filter = search.trim().toLowerCase();
  const matches = (templates ?? []).filter(
    ({ name, description }) =>
      name.toLowerCase().includes(filter) || description.toLowerCase().includes(filter),
  );
  const { rows, pagination } = useTablePage(matches, filter, 'containers.templates');
  const selected = matches.filter(({ id }) => checked.has(id));
  const pageCount = rows.filter(({ id }) => checked.has(id)).length;
  const disabled = pending || loading || !!loadError;

  function check(items: ComposeTemplate[], value: boolean) {
    const next = new Set(selected.map(({ id }) => id));
    for (const { id } of items) {
      if (value) next.add(id);
      else next.delete(id);
    }
    if (next.size > 100) {
      toast.error(t('containers.batchLimit'));
      return;
    }
    setChecked(next);
  }

  async function change(action: () => Promise<unknown>) {
    onSavingChange(true);
    try {
      await action();
      setChecked(new Set());
      setDialog(undefined);
      refresh();
    } finally {
      onSavingChange(false);
    }
  }

  async function remove(item?: ComposeTemplate) {
    await change(() =>
      item
        ? api.delete(templatePath + '/' + item.id, true)
        : api.post(templatePath + '/batch-delete', { ids: selected.map(({ id }) => id) }, true),
    );
    toast.success(t('common.selectionDeleted'));
  }

  const modal = { saving: pending, onSave: change, close: () => setDialog(undefined) };
  const create = () => setDialog({ mode: 'create' });

  return (
    <div className="border-t">
      <div className="flex flex-wrap items-center gap-2 px-card py-3">
        <Button onClick={create} disabled={disabled}>
          <Plus weight="bold" />
          {t('common.create')}
        </Button>
        <AsyncButton
          variant="outline"
          disabled={disabled || !selected.length}
          confirm={{
            title: t('dk.tpl.batchDelete') + ' · ' + selected.length,
            description: t('dk.tpl.deleteHint'),
            confirmText: t('common.delete'),
            destructive: true,
          }}
          onClick={() => remove()}
        >
          <Trash />
          {t('dk.tpl.batchDelete')}
          {selected.length ? ' (' + selected.length + ')' : ''}
        </AsyncButton>
        <Button variant="outline" disabled={disabled} onClick={() => setDialog({ mode: 'import' })}>
          <UploadSimple />
          {t('dk.tpl.import')}
        </Button>
        <AsyncButton
          variant="outline"
          disabled={disabled || !selected.length}
          confirm={{
            title: t('dk.tpl.export') + ' · ' + selected.length,
            description: t('dk.tpl.exportHint'),
            confirmText: t('dk.tpl.export'),
          }}
          onClick={async () => exportTemplates(selected)}
        >
          <DownloadSimple />
          {t('dk.tpl.export')}
        </AsyncButton>
        <SearchField
          value={search}
          onChange={(value) => {
            setSearch(value);
            setChecked(new Set());
          }}
          label={t('dk.tpl.search')}
          className="sm:ml-auto"
        />
      </div>
      {loadError ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 px-card pb-3">
          <span className="text-sm wrap-anywhere text-destructive">{loadError}</span>
          <Button variant="outline" size="sm" disabled={loading} onClick={refresh}>
            {t('containers.retry')}
          </Button>
        </div>
      ) : !templates ? (
        <p role="status" className="p-8 text-center text-sm text-muted-foreground">
          {t('common.loading')}
        </p>
      ) : !templates.length ? (
        <div className="grid justify-items-center gap-3 border-t px-card py-12 text-center">
          <Files aria-hidden className="size-8 text-muted-foreground" />
          <p className="text-sm text-muted-foreground">{t('dk.tpl.empty')}</p>
          <Button onClick={create} disabled={disabled}>
            <Plus weight="bold" />
            {t('dk.tpl.create')}
          </Button>
        </div>
      ) : (
        <>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-10">
                  <NativeInput
                    type="checkbox"
                    className="size-4 accent-primary"
                    aria-label={t('common.selectPage')}
                    disabled={disabled || !rows.length}
                    checked={!!rows.length && pageCount === rows.length}
                    ref={(el) => {
                      if (el) el.indeterminate = pageCount > 0 && pageCount < rows.length;
                    }}
                    onChange={(event) => check(rows, event.target.checked)}
                  />
                </TableHead>
                <TableHead>{t('common.name')}</TableHead>
                <TableHead>{t('dk.tpl.description')}</TableHead>
                <TableHead>{t('common.created')}</TableHead>
                <TableHead className="text-right">{t('common.actions')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {!rows.length && (
                <TableRow>
                  <TableCell colSpan={5} className="h-32 text-center text-muted-foreground">
                    {t('common.noResults')}
                  </TableCell>
                </TableRow>
              )}
              {rows.map((item) => (
                <TableRow key={item.id}>
                  <TableCell>
                    <NativeInput
                      type="checkbox"
                      className="size-4 accent-primary"
                      aria-label={item.name}
                      disabled={disabled}
                      checked={checked.has(item.id)}
                      onChange={(event) => check([item], event.target.checked)}
                    />
                  </TableCell>
                  <TableCell className="min-w-36">
                    <button
                      type="button"
                      className="cursor-pointer rounded-sm text-left font-medium wrap-anywhere text-primary hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                      onClick={() => setDialog({ mode: 'preview', item })}
                    >
                      {item.name}
                    </button>
                  </TableCell>
                  <TableCell className="min-w-32 whitespace-pre-wrap wrap-anywhere text-muted-foreground">
                    {item.description || '—'}
                  </TableCell>
                  <TableCell className="whitespace-nowrap tabular-nums">
                    {formatTimestamp(item.created_at)}
                  </TableCell>
                  <TableCell>
                    <div className="flex justify-end gap-1">
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={disabled}
                        onClick={() => onSelect(item)}
                      >
                        {t('dk.tpl.use')}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={disabled}
                        onClick={() =>
                          setDialog({
                            mode: 'edit',
                            item: { ...item, id: 0, name: item.name.slice(0, 96) + '-2' },
                          })
                        }
                      >
                        {t('common.copy')}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={disabled}
                        onClick={() => exportTemplates([item], true)}
                      >
                        <DownloadSimple /> YAML
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={disabled}
                        onClick={() => setDialog({ mode: 'edit', item })}
                      >
                        {t('common.edit')}
                      </Button>
                      <AsyncButton
                        size="sm"
                        variant="ghost"
                        className="text-destructive"
                        disabled={disabled}
                        confirm={{
                          title: t('dk.tpl.delete') + ' · ' + item.name,
                          description: t('dk.tpl.deleteHint'),
                          confirmText: t('common.delete'),
                          destructive: true,
                        }}
                        onClick={() => remove(item)}
                      >
                        {t('common.delete')}
                      </AsyncButton>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {pagination && <TablePagination {...pagination} />}
        </>
      )}
      <DialogPresence>
        {dialog &&
          (dialog.mode === 'import' ? (
            <ComposeTemplateImport {...modal} />
          ) : (
            <ComposeTemplateDialog
              {...modal}
              item={dialog.item}
              preview={dialog.mode === 'preview'}
            />
          ))}
      </DialogPresence>
    </div>
  );
}
