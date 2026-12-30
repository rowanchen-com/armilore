import { useState } from 'react';
import {
  CaretLeft,
  CaretRight,
  File,
  ArrowClockwise,
  MagnifyingGlassPlus,
  MagnifyingGlassMinus,
} from '@phosphor-icons/react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { CopyButton } from '@/components/common/copy-button';
import { Spinner } from '@/components/ui/spinner';
import { useI18n } from '@/hooks/use-i18n';
import { formatBytes, formatTimestamp } from '@/lib/format';
import { DownloadButton } from '@/components/common/download-button';
import { fileUrl } from '@/lib/files/download';
import { fileKind } from './file-kind';
import type { FileEntry } from './types';

const previewLimit = 16 * 1024 * 1024;
type Props = {
  entry: FileEntry;
  visible: FileEntry[];
  onSelect: (row: FileEntry) => void;
  onClose: () => void;
};

export function FilePreviewDialog({ entry, visible, onSelect, onClose }: Props) {
  const { t } = useI18n();
  const kind = fileKind(entry);
  const [dimensions, setDimensions] = useState<string>();
  const [zoom, setZoom] = useState(1);
  const [angle, setAngle] = useState(0);
  const rotated = angle % 180 !== 0;
  const images = visible.filter((row) => fileKind(row) === 'image');
  const index = images.findIndex((row) => row.path === entry.path);
  const gallery = kind === 'image' && index >= 0 && images.length > 1;
  const canPreview = kind === 'image' && entry.size <= previewLimit;
  const next = (delta: number) => onSelect(images[(index + delta + images.length) % images.length]);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className={canPreview ? 'max-w-4xl' : 'max-w-lg'}
        onKeyDown={(event) => {
          if (gallery && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
            event.preventDefault();
            next(event.key === 'ArrowLeft' ? -1 : 1);
          }
        }}
      >
        <DialogHeader>
          <DialogTitle className="truncate" title={entry.name}>
            {entry.name}
          </DialogTitle>
        </DialogHeader>
        {canPreview ? (
          <div className="relative h-[52dvh] min-h-40 overflow-auto rounded-lg border bg-muted/40 [container-type:size]">
            {dimensions === undefined && <Spinner className="absolute top-1/2 left-1/2 size-5" />}
            {dimensions === '' ? (
              <p className="text-sm text-muted-foreground">{t('fs.previewFailed')}</p>
            ) : (
              <div
                className="relative mx-auto min-h-full min-w-full overflow-hidden"
                style={{ width: zoom * 100 + 'cqw', height: zoom * 100 + 'cqh' }}
              >
                <img
                  src={fileUrl(entry)}
                  alt={entry.name}
                  decoding="async"
                  className="absolute top-1/2 left-1/2 max-w-none object-contain motion-safe:transition-transform"
                  style={{
                    width: zoom * 100 + (rotated ? 'cqh' : 'cqw'),
                    height: zoom * 100 + (rotated ? 'cqw' : 'cqh'),
                    transform: 'translate(-50%,-50%) rotate(' + angle + 'deg)',
                  }}
                  onLoad={(event) =>
                    setDimensions(
                      event.currentTarget.naturalWidth + ' × ' + event.currentTarget.naturalHeight,
                    )
                  }
                  onError={() => setDimensions('')}
                />
              </div>
            )}
          </div>
        ) : (
          <div className="flex items-center gap-3 rounded-lg border bg-muted/30 p-4 text-sm">
            <File className="size-8 shrink-0 text-muted-foreground" />
            <span>
              {kind === 'image'
                ? t('fs.previewLimit', { size: formatBytes(previewLimit) })
                : t('fs.downloadHint')}
            </span>
          </div>
        )}
        {kind === 'image' && (
          <div className="flex flex-wrap items-center justify-center gap-2">
            {gallery && (
              <>
                <Button
                  size="icon-sm"
                  variant="outline"
                  aria-label={t('fs.previousImage')}
                  onClick={() => next(-1)}
                >
                  <CaretLeft />
                </Button>
                <span className="text-xs tabular-nums">
                  {index + 1} / {images.length}
                </span>
                <Button
                  size="icon-sm"
                  variant="outline"
                  aria-label={t('fs.nextImage')}
                  onClick={() => next(1)}
                >
                  <CaretRight />
                </Button>
              </>
            )}
            {dimensions && (
              <>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  disabled={zoom <= 0.25}
                  aria-label={t('fs.zoomOut')}
                  onClick={() => setZoom(zoom - 0.25)}
                >
                  <MagnifyingGlassMinus />
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  className="tabular-nums"
                  title={t('fs.resetImage')}
                  onClick={() => {
                    setZoom(1);
                    setAngle(0);
                  }}
                >
                  {zoom * 100}%
                </Button>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  disabled={zoom >= 4}
                  aria-label={t('fs.zoomIn')}
                  onClick={() => setZoom(zoom + 0.25)}
                >
                  <MagnifyingGlassPlus />
                </Button>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={t('fs.rotate')}
                  onClick={() => setAngle(angle + 90)}
                >
                  <ArrowClockwise />
                </Button>
              </>
            )}
          </div>
        )}
        <div className="min-w-0 space-y-1 text-sm text-muted-foreground">
          <div className="flex min-w-0 items-center gap-1">
            <span className="truncate font-mono text-xs" title={entry.path}>
              {entry.path}
            </span>
            <CopyButton variant="ghost" text={entry.path} />
          </div>
          <p className="text-xs tabular-nums">
            {[dimensions, formatBytes(entry.size), formatTimestamp(entry.modified)]
              .filter(Boolean)
              .join(' · ')}
          </p>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t('common.close')}
          </Button>
          <DownloadButton source={entry} />
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
