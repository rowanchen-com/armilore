import { useState } from 'react';
import { useI18n } from '@/hooks/use-i18n';
import { NativeInput } from '@/components/ui/native-input';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { TextWindow } from './use-text-window';

const rangeKey = /^(Arrow(Up|Down|Left|Right)|Home|End|PageUp|PageDown)$/;

interface Props {
  start: number;
  page: TextWindow;
  disabled: boolean;
  pause: () => void;
  seek: (offset: number) => void;
}

// The API uses zero-based byte offsets. Display one-based positions, just
// like the byte range in the header. Drag locally and fetch only on release.
export function TextPosition({ start, page, disabled, pause, seek }: Props) {
  const { t, locale } = useI18n();
  const total = page.snapshot;
  // Keep the same controls focused across requests; only the draft belongs
  // to one page. The requested byte can be in the middle of the first line.
  const [entry, setEntry] = useState<{ page: TextWindow; value: string }>();
  const draft = entry?.page === page ? entry.value : undefined;
  function change(value: string) {
    if (disabled) return;
    pause();
    setEntry({ page, value });
  }
  const current = start + 1;
  const value = Number(draft ?? current);
  const valid = Number.isSafeInteger(value) && value >= 1 && value <= total;
  const offset = valid ? value - 1 : start;
  const label = t('fs.seekByte');
  const ratio = offset / Math.max(1, total - 1);

  function jump(byte: number) {
    if (!disabled && Number.isSafeInteger(byte) && byte > 0 && byte <= total) seek(byte - 1);
  }
  return (
    <form
      className="flex flex-wrap items-center gap-2 text-xs tabular-nums"
      onSubmit={(event) => {
        event.preventDefault();
        if (!disabled && valid) jump(value);
      }}
    >
      <span className="w-14 shrink-0 text-right font-mono text-muted-foreground">
        {(ratio * 100).toFixed(2)}%
      </span>
      <NativeInput
        type="range"
        min={1}
        max={total}
        step={1}
        value={offset + 1}
        aria-label={label}
        aria-valuetext={t('fs.seekPosition', {
          byte: (offset + 1).toLocaleString(locale),
          total: total.toLocaleString(locale),
        })}
        className="h-6 min-w-28 flex-1 cursor-pointer accent-primary aria-disabled:opacity-50"
        aria-disabled={disabled}
        onPointerDown={(event) => {
          if (disabled) {
            event.preventDefault();
            return;
          }
          pause();
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onChange={(event) => change(event.currentTarget.value)}
        onPointerUp={(event) => jump(event.currentTarget.valueAsNumber)}
        onPointerCancel={() => setEntry(undefined)}
        onKeyDown={(event) => {
          if (disabled && rangeKey.test(event.key)) {
            event.preventDefault();
          }
        }}
        onKeyUp={(event) => {
          if (rangeKey.test(event.key)) {
            jump(event.currentTarget.valueAsNumber);
          }
        }}
      />
      <div className="ml-auto flex items-center gap-2">
        <Input
          type="number"
          inputMode="numeric"
          className="h-8 w-36 font-mono text-xs"
          min={1}
          max={total}
          step={1}
          required
          readOnly={disabled}
          value={draft ?? current}
          aria-label={label}
          onFocus={(event) => {
            pause();
            event.currentTarget.select();
          }}
          onChange={(event) => change(event.target.value)}
        />
        <Button type="submit" size="sm" disabled={disabled || !valid} variant="outline">
          {label}
        </Button>
      </div>
    </form>
  );
}
