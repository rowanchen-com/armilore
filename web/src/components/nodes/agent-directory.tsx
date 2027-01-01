import { useEffect, useState } from 'react';
import { Folder, File, ArrowUp } from '@phosphor-icons/react';
import { DialogPresence } from '@/components/ui/dialog';
import { formatBytes, formatTimestamp } from '@/lib/format';
import { useI18n } from '@/hooks/use-i18n';
import { Button } from '@/components/ui/button';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { AgentFileDialog, type FileSelection } from './agent-file-dialog';
import { useReport, type AgentViewProps } from './use-agent-report';
import { ReportStatus } from './report-status';

type Entry = { name: string; is_dir: boolean; symlink?: boolean; size: number; modified?: number };
export function Directory({ node, lock }: AgentViewProps) {
  const [selection, setSelection] = useState<FileSelection>();
  useEffect(() => {
    lock(!!selection);
    return () => lock(false);
  }, [selection, lock]);
  const { t } = useI18n();
  const [path, setPath] = useState('/');
  const [input, setInput] = useState('/');
  const [offset, setOffset] = useState(0);
  const report = useReport<{
    entries: Entry[];
    path: string;
    more?: boolean;
    editable?: boolean;
    sites_dir?: string;
  }>(node, 'files.list', {
    path,
    offset,
  });
  const data = report.data;
  const here = data?.path ?? path;
  function open(next: string) {
    setPath(next);
    setInput(next);
    setOffset(0);
  }
  return (
    <Card>
      <CardHeader className="flex-wrap gap-2">
        <CardTitle>
          {node.name} · {t('agx.directory')}
        </CardTitle>
        <ReportStatus report={report} />
      </CardHeader>
      <CardContent className="space-y-3">
        <form
          className="flex items-center gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            open(input);
          }}
        >
          <Button
            type="button"
            variant="outline"
            size="icon"
            disabled={here === '/'}
            aria-label={t('agx.parent')}
            onClick={() => open(here.slice(0, here.lastIndexOf('/')) || '/')}
          >
            <ArrowUp />
          </Button>
          <Input
            className="font-mono"
            required
            value={input}
            onChange={(e) => setInput(e.target.value)}
            aria-label={t('agx.directory')}
          />
          <Button type="submit">{t('agx.open')}</Button>
        </form>
        {data?.sites_dir && (
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" onClick={() => open(data.sites_dir!)}>
              {t('agx.sites')}
            </Button>
            {data.editable && (
              <>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setSelection({ kind: 'create', path: here })}
                >
                  {t('fs.create')}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setSelection({ kind: 'mkdir', path: here })}
                >
                  {t('fs.mkdir')}
                </Button>
              </>
            )}
            <span className="text-xs text-muted-foreground">
              {t('agx.editLimit', { path: data.sites_dir })}
            </span>
          </div>
        )}
        <DialogPresence>
          {selection && (
            <AgentFileDialog
              node={node}
              selection={selection}
              close={() => setSelection(undefined)}
              done={() => {
                setSelection(undefined);
                report.reload();
              }}
            />
          )}
        </DialogPresence>
        {data && (
          <>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('common.name')}</TableHead>
                  <TableHead>{t('fs.size')}</TableHead>
                  <TableHead>{t('agx.modified')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.entries.map((file) => (
                  <TableRow key={file.name}>
                    <TableCell>
                      {file.is_dir ? (
                        <button
                          type="button"
                          className="flex items-center gap-2 text-primary hover:underline"
                          onClick={() => open((here === '/' ? '' : here) + '/' + file.name)}
                        >
                          <Folder />
                          {file.name}
                        </button>
                      ) : data.editable && !file.symlink && file.size <= 524288 ? (
                        <button
                          type="button"
                          className="flex items-center gap-2 text-primary hover:underline"
                          onClick={() =>
                            setSelection({ kind: 'edit', path: here + '/' + file.name })
                          }
                        >
                          <File />
                          {file.name}
                        </button>
                      ) : (
                        <span className="flex items-center gap-2">
                          <File />
                          {file.name}
                          {file.symlink ? ' ↗' : ''}
                        </span>
                      )}
                    </TableCell>
                    <TableCell>{file.is_dir ? '—' : formatBytes(file.size)}</TableCell>
                    <TableCell>{formatTimestamp(file.modified)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            {!data.entries.length && (
              <p className="py-6 text-center text-sm text-muted-foreground">{t('common.empty')}</p>
            )}
            {(offset > 0 || data.more) && (
              <div className="flex justify-end gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={!offset}
                  onClick={() => setOffset(offset - 200)}
                >
                  ←
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={!data.more}
                  onClick={() => setOffset(offset + 200)}
                >
                  →
                </Button>
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}
