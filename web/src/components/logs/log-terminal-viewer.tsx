import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Check, Copy, DownloadSimple, TextAlignLeft, Trash } from '@phosphor-icons/react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { useI18n } from '@/hooks/use-i18n';
import { formatBytes } from '@/lib/format';
import { cn } from '@/lib/utils';

export type LogHighlightMode = 'system' | 'nginx';

interface LogTerminalViewerProps {
  lines: string[];
  mode: LogHighlightMode;
  filename: string;
  size: number;
  follow?: boolean;
  search?: string;
  loading?: boolean;
  emptyText: string;
  onClear?: () => void;
  clearing?: boolean;
}

/** Highlights search matches inside a plain text span. */
function highlightSearch(text: string, needle: string, keyPrefix: string): ReactNode {
  if (!needle) return text;
  const lower = text.toLowerCase();
  const target = needle.toLowerCase();
  if (!lower.includes(target)) return text;

  const nodes: ReactNode[] = [];
  let cursor = 0;
  let idx = lower.indexOf(target, cursor);
  let part = 0;
  while (idx !== -1) {
    if (idx > cursor) nodes.push(text.slice(cursor, idx));
    nodes.push(
      <mark
        key={`${keyPrefix}-m-${part++}`}
        className="rounded-[2px] bg-amber-400/25 px-0.5 text-amber-200"
      >
        {text.slice(idx, idx + target.length)}
      </mark>,
    );
    cursor = idx + target.length;
    idx = lower.indexOf(target, cursor);
  }
  if (cursor < text.length) nodes.push(text.slice(cursor));
  return nodes;
}

function renderSystemLine(line: string, needle: string, lineIdx: number): ReactNode {
  // Match tracing_subscriber ISO timestamp + level + target + message
  const tracingMatch = line.match(
    /^(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?)\s+(TRACE|DEBUG|INFO|WARN|ERROR)\s+([^:]+:)(.*)$/,
  );
  if (tracingMatch) {
    const [, ts, level, target, rest] = tracingMatch;
    const levelClass =
      level === 'ERROR'
        ? 'text-rose-400 font-semibold'
        : level === 'WARN'
          ? 'text-amber-300 font-semibold'
          : level === 'INFO'
            ? 'text-sky-400 font-medium'
            : 'text-slate-500';
    return (
      <>
        <span className="text-slate-500">{ts}</span> <span className={levelClass}>{level}</span>{' '}
        <span className="text-emerald-400/85">
          {highlightSearch(target, needle, `${lineIdx}-t`)}
        </span>
        <span className="text-slate-200">{highlightSearch(rest, needle, `${lineIdx}-m`)}</span>
      </>
    );
  }

  // Match bracketed `[2026-12-25 00:00:00] [INFO] ...`
  const bracketMatch = line.match(/^(\[[^\]]+\])\s*(\[(?:INFO|WARN|ERROR|DEBUG)\])(.*)$/i);
  if (bracketMatch) {
    const [, ts, lvl, rest] = bracketMatch;
    const upper = lvl.toUpperCase();
    const levelClass = upper.includes('ERROR')
      ? 'text-rose-400 font-semibold'
      : upper.includes('WARN')
        ? 'text-amber-300 font-semibold'
        : upper.includes('INFO')
          ? 'text-sky-400 font-medium'
          : 'text-slate-500';
    return (
      <>
        <span className="text-slate-500">{ts}</span> <span className={levelClass}>{lvl}</span>
        <span className="text-slate-200">{highlightSearch(rest, needle, `${lineIdx}-b`)}</span>
      </>
    );
  }

  return <span className="text-slate-200">{highlightSearch(line, needle, `${lineIdx}-p`)}</span>;
}

function renderNginxLine(line: string, needle: string, lineIdx: number): ReactNode {
  // Nginx error log: `2026/12/15 06:43:34 [error] 37#37: *64863 ...`
  const errMatch = line.match(
    /^(\d{4}\/\d{2}\/\d{2}\s+\d{2}:\d{2}:\d{2})\s+(\[(?:emerg|alert|crit|error|warn|notice|info|debug)\])(.*)$/i,
  );
  if (errMatch) {
    const [, ts, lvl, rest] = errMatch;
    const lower = lvl.toLowerCase();
    const levelClass =
      lower.includes('error') ||
      lower.includes('crit') ||
      lower.includes('emerg') ||
      lower.includes('alert')
        ? 'text-rose-400 font-semibold'
        : lower.includes('warn')
          ? 'text-amber-300 font-semibold'
          : 'text-sky-400';
    return (
      <>
        <span className="text-slate-500">{ts}</span> <span className={levelClass}>{lvl}</span>
        <span className="text-slate-200">{highlightSearch(rest, needle, `${lineIdx}-e`)}</span>
      </>
    );
  }

  // Nginx combined access log: `1.2.3.4 - - [date] "GET /path HTTP/2.0" 200 1234 "ref" "ua"`
  const accMatch = line.match(
    /^(\S+)(\s+\S+\s+\S+\s+)(\[[^\]]+\])(\s+")([A-Z]+)(\s+[^"]*?)(")\s+(\d{3})(\s+\d+)(.*)$/,
  );
  if (accMatch) {
    const [, ip, mid, ts, q1, method, uri, q2, status, bytes, rest] = accMatch;
    const code = Number(status);
    const statusClass =
      code >= 500
        ? 'text-rose-400 font-semibold'
        : code >= 400
          ? 'text-amber-300 font-semibold'
          : code >= 300
            ? 'text-sky-400 font-medium'
            : 'text-emerald-400 font-medium';
    return (
      <>
        <span className="text-cyan-400">{highlightSearch(ip, needle, `${lineIdx}-ip`)}</span>
        <span className="text-slate-500">{mid}</span>
        <span className="text-slate-400">{ts}</span>
        <span className="text-slate-500">{q1}</span>
        <span className="text-sky-300 font-medium">{method}</span>
        <span className="text-amber-100/90">{highlightSearch(uri, needle, `${lineIdx}-uri`)}</span>
        <span className="text-slate-500">{q2}</span> <span className={statusClass}>{status}</span>
        <span className="text-slate-400">{bytes}</span>
        <span className="text-slate-400/90">{highlightSearch(rest, needle, `${lineIdx}-r`)}</span>
      </>
    );
  }

  return <span className="text-slate-200">{highlightSearch(line, needle, `${lineIdx}-n`)}</span>;
}

export function LogTerminalViewer({
  lines,
  mode,
  filename,
  size,
  follow = false,
  search = '',
  loading = false,
  emptyText,
  onClear,
  clearing = false,
}: LogTerminalViewerProps) {
  const { t } = useI18n();
  const [wrap, setWrap] = useState(false);
  const [copied, setCopied] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const joined = useMemo(() => lines.join('\n'), [lines]);

  useEffect(() => {
    if (!follow || !scrollRef.current) return;
    scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [lines, follow]);

  async function handleCopy() {
    if (!joined) return;
    try {
      await navigator.clipboard.writeText(joined);
      setCopied(true);
      toast.success(t('common.copied'));
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      toast.error(t('common.copyFailed'));
    }
  }

  function handleDownload() {
    if (!joined) return;
    const blob = new Blob([joined], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename || 'armilore.log';
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <div className="overflow-hidden rounded-[12px] border border-border bg-[#0d0f14] text-slate-200 shadow-xs">
      {/* Terminal Status Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] bg-[#13161e] px-3.5 py-2 text-xs">
        <div className="flex min-w-0 items-center gap-2.5">
          {follow && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
              <span className="size-1.5 animate-pulse rounded-full bg-emerald-400" />
              LIVE
            </span>
          )}
          <span className="truncate font-mono text-[12px] text-slate-300">{filename}</span>
          <span className="text-white/20">·</span>
          <span className="shrink-0 font-mono text-[11.5px] text-slate-400 tabular-nums">
            {lines.length} {t('logs.linesUnit')}
          </span>
          <span className="text-white/20">·</span>
          <span className="shrink-0 font-mono text-[11.5px] text-slate-400 tabular-nums">
            {formatBytes(size)}
          </span>
        </div>

        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setWrap((v) => !v)}
            className={cn(
              'h-7 px-2 text-xs text-slate-300 hover:bg-white/10 hover:text-white',
              wrap && 'bg-white/10 text-white',
            )}
          >
            <TextAlignLeft weight="regular" className="size-3.5" />
            {t('logs.wrap')}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={lines.length === 0}
            onClick={handleCopy}
            className="h-7 px-2 text-xs text-slate-300 hover:bg-white/10 hover:text-white disabled:opacity-35"
          >
            {copied ? (
              <Check weight="bold" className="size-3.5 text-emerald-400" />
            ) : (
              <Copy className="size-3.5" />
            )}
            {t('common.copy')}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={lines.length === 0}
            onClick={handleDownload}
            className="h-7 px-2 text-xs text-slate-300 hover:bg-white/10 hover:text-white disabled:opacity-35"
          >
            <DownloadSimple weight="regular" className="size-3.5" />
            {t('logs.download')}
          </Button>
          {onClear && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={clearing || loading}
              onClick={onClear}
              className="h-7 px-2 text-xs text-rose-300 hover:bg-rose-500/15 hover:text-rose-200 disabled:opacity-35"
            >
              <Trash className="size-3.5" />
              {t('logs.clear')}
            </Button>
          )}
        </div>
      </div>

      {/* Log Canvas */}
      <div
        ref={scrollRef}
        className="h-[540px] overflow-auto px-3 py-3 font-mono text-[12.5px] leading-[1.65] tabular-nums"
      >
        {loading && lines.length === 0 ? (
          <div className="flex h-full items-center justify-center text-xs text-slate-400">
            {t('common.loading')}
          </div>
        ) : lines.length === 0 ? (
          <div className="flex h-full items-center justify-center text-xs text-slate-400">
            {emptyText}
          </div>
        ) : (
          <div className="min-w-max">
            {lines.map((line, i) => (
              <div
                key={i}
                className={cn(
                  'flex gap-3 rounded-[3px] px-1.5 hover:bg-white/[0.04]',
                  wrap ? 'whitespace-pre-wrap break-all' : 'whitespace-pre',
                )}
              >
                <span className="w-10 shrink-0 text-right text-[11px] text-slate-600 select-none">
                  {i + 1}
                </span>
                <span className="min-w-0 flex-1">
                  {mode === 'nginx'
                    ? renderNginxLine(line, search.trim(), i)
                    : renderSystemLine(line, search.trim(), i)}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
