import { showBatchFailures } from '@/components/batch-failures';
import { useEffect, useState } from 'react';
import { CloudArrowDown, Folder, MagnifyingGlass, FileText } from '@phosphor-icons/react';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/async-button';
import { Badge } from '@/components/ui/badge';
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
import { Switch } from '@/components/ui/switch';
import type { FileEntry } from '@/components/files/types';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage } from '@/lib/api';
import { formatBytes } from '@/lib/format';

interface SearchHit {
  path: string;
  name: string;
  is_dir: boolean;
  match_type: string;
  line: number;
  snippet: string;
}

export function FileSearchDialog({
  showHidden,
  open,
  dir,
  onClose,
  onNavigate,
}: {
  open: boolean;
  dir: string;
  onClose: () => void;
  showHidden: boolean;
  onNavigate: (targetDir: string) => void;
}) {
  const { t } = useI18n();
  const [query, setQuery] = useState('');
  const [content, setContent] = useState(true);
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [searched, setSearched] = useState(false);

  async function runSearch() {
    if (!query.trim()) return;
    try {
      const qs = new URLSearchParams({
        dir,
        query: query.trim(),
        show_hidden: String(showHidden),
        content: content ? 'true' : 'false',
      });
      const res = await api.get<{ items: SearchHit[] }>(`/files/search?${qs.toString()}`);
      setHits(res.items || []);
      setSearched(true);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[82vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t('fsx.search')}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <div className="flex gap-2">
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void runSearch()}
              placeholder={t('fsx.searchPlaceholder')}
            />
            <AsyncButton onClick={runSearch}>
              <MagnifyingGlass className="size-3.5" />
              {t('fsx.search')}
            </AsyncButton>
          </div>
          <label className="flex items-center gap-2 text-xs">
            <Switch checked={content} onCheckedChange={setContent} />
            {t('fsx.searchContent')}
          </label>
          {searched && (
            <div className="text-xs text-muted-foreground">
              {t('fsx.searchHits', { count: hits.length })}
            </div>
          )}
          <div className="max-h-80 space-y-1.5 overflow-y-auto">
            {hits.map((h, idx) => (
              <button
                key={`${h.path}-${idx}`}
                type="button"
                onClick={() => {
                  const targetDir = h.is_dir ? h.path : h.path.replace(/[\\/][^\\/]+$/, '') || dir;
                  onNavigate(targetDir);
                  onClose();
                }}
                className="flex w-full cursor-pointer flex-col gap-0.5 rounded-md border bg-card px-3 py-2 text-left hover:border-primary/50"
              >
                <div className="flex items-center gap-2 text-xs font-medium">
                  {h.is_dir ? (
                    <Folder className="size-3.5 shrink-0 text-primary" />
                  ) : (
                    <FileText className="size-3.5 shrink-0 text-muted-foreground" />
                  )}
                  <span className="truncate font-mono">{h.path}</span>
                  <Badge variant="outline" className="ml-auto text-2xs">
                    {h.match_type === 'content' ? `L${h.line}` : 'name'}
                  </Badge>
                </div>
                {h.snippet && (
                  <div className="truncate font-mono text-2xs text-muted-foreground">
                    {h.snippet}
                  </div>
                )}
              </button>
            ))}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function RemoteFetchDialog({
  open,
  dir,
  onClose,
  onDone,
}: {
  open: boolean;
  dir: string;
  onClose: () => void;
  onDone: () => Promise<void>;
}) {
  const { t } = useI18n();
  const [url, setUrl] = useState('');
  const [filename, setFilename] = useState('');

  async function run() {
    if (!url.trim()) return;
    try {
      await api.post('/files/fetch-url', {
        dir,
        url: url.trim(),
        filename: filename.trim(),
      });
      toast.success(t('common.success'));
      setUrl('');
      setFilename('');
      onClose();
      await onDone();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <CloudArrowDown className="size-4 text-primary" />
            {t('fsx.remoteFetch')}
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1">
            <Label className="text-xs">{t('fsx.remoteUrl')}</Label>
            <Input
              className="font-mono"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://example.com/archive.tar.gz"
            />
          </div>
          <div className="space-y-1">
            <Label className="text-xs">{t('fsx.remoteFilename')}</Label>
            <Input
              className="font-mono"
              value={filename}
              onChange={(e) => setFilename(e.target.value)}
              placeholder="archive.tar.gz"
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <AsyncButton onClick={run}>{t('fsx.remoteFetch')}</AsyncButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function DirSizeDialog({
  entry,
  onClose,
}: {
  entry: FileEntry | null;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [result, setResult] = useState<{
    bytes: number;
    files: number;
    dirs: number;
    truncated: boolean;
  } | null>(null);

  useEffect(() => {
    if (!entry) return;
    let alive = true;
    void api
      .get<{ bytes: number; files: number; dirs: number; truncated: boolean }>(
        `/files/size?path=${encodeURIComponent(entry.path)}`,
      )
      .then((res) => {
        if (alive) setResult(res);
      })
      .catch((e: unknown) => toast.error(errorMessage(e)));
    return () => {
      alive = false;
    };
  }, [entry]);

  return (
    <Dialog
      open={!!entry}
      onOpenChange={(o) => {
        if (!o) {
          setResult(null);
          onClose();
        }
      }}
    >
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t('fsx.dirSize')}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <div className="truncate font-mono text-xs text-muted-foreground">{entry?.path}</div>
          {!result ? (
            <p className="py-4 text-center text-xs text-muted-foreground">{t('common.loading')}</p>
          ) : (
            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="rounded-md border bg-muted/30 p-3">
                <div className="text-2xs text-muted-foreground">{t('fs.size')}</div>
                <div className="mt-1 font-mono text-sm font-semibold">
                  {result.truncated && '≥ '}
                  {formatBytes(result.bytes)}
                  {result.truncated && (
                    <p className="text-xs text-muted-foreground">{t('fs.partial')}</p>
                  )}
                </div>
              </div>
              <div className="rounded-md border bg-muted/30 p-3">
                <div className="text-2xs text-muted-foreground">{t('fsx.sizeFiles')}</div>
                <div className="mt-1 font-mono text-sm font-semibold">{result.files}</div>
              </div>
              <div className="rounded-md border bg-muted/30 p-3">
                <div className="text-2xs text-muted-foreground">{t('fsx.sizeDirs')}</div>
                <div className="mt-1 font-mono text-sm font-semibold">{result.dirs}</div>
              </div>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function OwnershipDialog({
  entry,
  onClose,
  onDone,
}: {
  entry: FileEntry | null;
  onClose: () => void;
  onDone: () => Promise<void>;
}) {
  const { t } = useI18n();
  const [mode, setMode] = useState('0755');
  const [owner, setOwner] = useState('');
  const [group, setGroup] = useState('');
  const [recursive, setRecursive] = useState(true);

  async function apply() {
    if (!entry) return;
    try {
      await api.post('/files/ownership', {
        path: entry.path,
        mode: mode.trim(),
        owner: owner.trim(),
        group: group.trim(),
        recursive,
      });
      toast.success(t('common.success'));
      onClose();
      await onDone();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  return (
    <Dialog open={!!entry} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t('fsx.recursivePerms')}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3">
          <div className="truncate font-mono text-xs text-muted-foreground">{entry?.path}</div>
          <div className="grid grid-cols-3 gap-2">
            <div className="space-y-1">
              <Label className="text-xs">{t('fs.octalMode')}</Label>
              <Input className="font-mono" value={mode} onChange={(e) => setMode(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">{t('fsx.ownerUser')}</Label>
              <Input
                className="font-mono"
                value={owner}
                onChange={(e) => setOwner(e.target.value)}
                placeholder="www-data"
              />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">{t('fsx.ownerGroup')}</Label>
              <Input
                className="font-mono"
                value={group}
                onChange={(e) => setGroup(e.target.value)}
                placeholder="www-data"
              />
            </div>
          </div>
          <label className="flex items-center justify-between rounded-md border px-3 py-2 text-xs">
            {t('fsx.recursive')}
            <Switch checked={recursive} onCheckedChange={setRecursive} />
          </label>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <AsyncButton onClick={apply}>{t('common.save')}</AsyncButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function BatchTransferDialog({
  action,
  paths,
  defaultDir,
  onClose,
  onDone,
}: {
  action: 'copy' | 'move' | null;
  paths: string[];
  defaultDir: string;
  onClose: () => void;
  onDone: () => Promise<void>;
}) {
  const { t } = useI18n();
  const [targetDir, setTargetDir] = useState(defaultDir);

  async function run() {
    if (!action || !targetDir.trim()) return;
    try {
      const res = await api.post<{
        processed: number;
        failed: number;
        failures?: { path: string; error: string }[];
      }>('/files/batch', {
        action,
        paths,
        target_dir: targetDir.trim(),
      });
      if (res.failed > 0) {
        showBatchFailures(t, res.processed, res.failed, res.failures || []);
      } else {
        toast.success(t('common.success'));
      }
      onClose();
      await onDone();
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  return (
    <Dialog open={!!action} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            {action === 'copy' ? t('fsx.batchCopy') : t('fsx.batchMove')} ({paths.length})
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-2">
          <Label className="text-xs">{t('fsx.batchTargetDir')}</Label>
          <Input
            className="font-mono"
            value={targetDir}
            onChange={(e) => setTargetDir(e.target.value)}
            placeholder={defaultDir}
          />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <AsyncButton onClick={run}>{t('common.save')}</AsyncButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
