import {
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  ArrowUp,
  ArrowDown,
  CaretDown,
  Check,
  MagnifyingGlass,
  DownloadSimple,
  TextAlignLeft,
  Trash,
} from '@phosphor-icons/react';
import { CopyButton } from '@/components/common/copy-button';
import { LogLine, type LogHighlightMode } from './log-line';
import { LogFindBar } from './log-find-bar';
import { useLogTail } from './use-log-tail';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useI18n } from '@/hooks/use-i18n';
import { formatBytes } from '@/lib/format';
import { cn } from '@/lib/utils';
import { downloadLog } from '@/lib/download-log';

const fontSizes = [12, 13, 14, 16, 18, 20, 22, 24];

interface LogTerminalViewerProps {
  lines: string[];
  mode: LogHighlightMode;
  filename: string;
  size: number;
  follow?: boolean;
  onFollowChange?: (active: boolean) => void;
  heightClass?: string;
  fill?: boolean;
  search?: string;
  loading?: boolean;
  emptyText: string;
  onClear?: () => void;
  externalFind?: {
    active: boolean;
    open: () => void;
    close: () => void;
    bar: ReactNode;
    highlight?: { from: number; to: number };
  };
  pagePosition?: 'top' | 'bottom';
  downloadFile?: () => void;
  showExcerptDownload?: boolean;
  copyContent?: string;
  clearing?: boolean;
}

export function LogTerminalViewer({
  lines: incoming,
  mode,
  filename,
  size: incomingSize,
  follow: live = false,
  onFollowChange,
  heightClass,
  fill,
  search = '',
  loading = false,
  emptyText,
  onClear,
  pagePosition,
  externalFind,
  downloadFile,
  showExcerptDownload = true,
  copyContent: incomingContent,
  clearing = false,
}: LogTerminalViewerProps) {
  const { t } = useI18n();
  const {
    lines,
    size,
    copyContent,
    pausedByScroll,
    unread,
    pause: pauseScroll,
    resume,
  } = useLogTail(
    { lines: incoming, size: incomingSize, copyContent: incomingContent },
    live,
    onFollowChange,
    search,
    clearing || (!!externalFind && !live),
  );
  const follow = live && !pausedByScroll;
  const [wrap, setWrap] = useState(() => localStorage.getItem('armilore.logs.wrap') === '1');
  const [fontSize, setFontSize] = useState(() => {
    const saved = Number(localStorage.getItem('armilore.logs.fontSize'));
    return fontSizes.includes(saved) ? saved : 13;
  });
  const [finding, setFinding] = useState(false);
  const [term, setTerm] = useState('');
  const [position, setPosition] = useState(0);
  const keyword = useDeferredValue(finding && !follow ? term.trim().toLowerCase() : '');
  const matches = useMemo(
    () =>
      keyword ? lines.flatMap((line, i) => (line.toLowerCase().includes(keyword) ? [i] : [])) : [],
    [lines, keyword],
  );
  const current = matches.length ? position % matches.length : 0;
  const highlight = externalFind?.highlight;
  const focused = highlight ? 0 : matches[current];
  const findActive = externalFind?.active ?? finding;
  const findRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const lastTop = useRef(0);
  const lastScrollHeight = useRef(0);
  const userScroll = useRef(false);
  const programmaticScroll = useRef(false);
  const programmaticFrame = useRef<number | undefined>(undefined);
  const contentChanged = useRef(false);
  useLayoutEffect(() => {
    contentChanged.current = true;
  }, [lines, wrap, fontSize, heightClass]);
  const returningToTail = useRef(false);

  const joined = useMemo(() => lines.join('\n'), [lines]);

  function setScrollTop(top: number) {
    const el = scrollRef.current;
    if (!el) return;
    programmaticScroll.current = true;
    el.scrollTop = top;
    lastTop.current = el.scrollTop;
    lastScrollHeight.current = el.scrollHeight;
    if (programmaticFrame.current !== undefined)
      window.cancelAnimationFrame(programmaticFrame.current);
    programmaticFrame.current = window.requestAnimationFrame(() => {
      programmaticScroll.current = false;
      programmaticFrame.current = undefined;
      if (scrollRef.current) {
        lastTop.current = scrollRef.current.scrollTop;
        lastScrollHeight.current = scrollRef.current.scrollHeight;
      }
    });
  }

  function setScrollBottom() {
    const el = scrollRef.current;
    if (el) setScrollTop(el.scrollHeight);
  }

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if ((follow && !finding) || returningToTail.current) {
      returningToTail.current = false;
      setScrollBottom();
    } else {
      lastTop.current = el.scrollTop;
      lastScrollHeight.current = el.scrollHeight;
    }
  }, [lines, follow, wrap, heightClass, fontSize, finding, pausedByScroll]);

  useLayoutEffect(() => {
    if (!pagePosition || !scrollRef.current || pausedByScroll || finding || follow) return;
    setScrollTop(pagePosition === 'bottom' ? scrollRef.current.scrollHeight : 0);
  }, [lines, pagePosition, pausedByScroll, finding, follow]);
  useEffect(
    () => () => {
      if (programmaticFrame.current !== undefined)
        window.cancelAnimationFrame(programmaticFrame.current);
      programmaticScroll.current = false;
    },
    [],
  );
  useEffect(() => {
    if (!findActive || follow || focused == null || !scrollRef.current) return;
    const row = scrollRef.current.querySelector('[aria-current="true"]');
    (row?.querySelector('mark') ?? row)?.scrollIntoView({ block: 'center', inline: 'nearest' });
  }, [focused, keyword, wrap, fontSize, heightClass, findActive, follow, highlight]);
  function openFind() {
    if (externalFind) return externalFind.open();
    pauseScroll();
    if (finding) findRef.current?.select();
    else setFinding(true);
  }
  function closeFind() {
    externalFind?.close();
    setFinding(false);
    setTerm('');
    setPosition(0);
    scrollRef.current?.focus({ preventScroll: true });
  }

  function jump(end: boolean) {
    const el = scrollRef.current;
    if (!el) return;
    if (findActive) closeFind();
    if (!end) pauseScroll();
    else if (pausedByScroll) {
      returningToTail.current = true;
      resume();
      return;
    }
    setScrollTop(end ? el.scrollHeight : 0);
  }

  return (
    <div
      data-log-viewer=""
      data-log-find={findActive || undefined}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === 'Escape' && findActive) {
          event.preventDefault();
          event.stopPropagation();
          closeFind();
        }
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
          event.preventDefault();
          openFind();
        }
      }}
      className={cn(
        'relative overflow-hidden rounded-[12px] border border-border bg-[#0d0f14] text-slate-200 shadow-xs',
        fill && 'flex min-h-52 flex-auto flex-col max-sm:shrink-0',
      )}
    >
      {/* Terminal Status Bar */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] bg-[#13161e] px-3.5 py-2 text-xs">
        <div className="flex min-w-0 max-w-full items-center gap-2.5">
          {follow && (
            <Badge variant="success" className="text-emerald-300">
              {t('logs.follow')}
            </Badge>
          )}
          <span className="min-w-0 truncate font-mono text-xs text-slate-300" title={filename}>
            {filename}
          </span>
          <span className="h-3 w-px bg-slate-500" aria-hidden />
          <span className="shrink-0 font-mono text-xs text-slate-400 tabular-nums">
            {lines.length} {t('logs.linesUnit')}
          </span>
          <span className="h-3 w-px bg-slate-500 max-sm:hidden" aria-hidden />
          <span className="shrink-0 font-mono text-xs text-slate-400 tabular-nums max-sm:hidden">
            {formatBytes(size)}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-pressed={findActive}
            onClick={() => (findActive ? closeFind() : openFind())}
            className="h-7 px-2 text-xs text-slate-300 hover:bg-white/10 hover:text-white aria-pressed:bg-white/10"
          >
            <MagnifyingGlass />
            {t('logs.find')}
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label={t('logs.fontSize')}
                title={t('logs.fontSize')}
                className="h-7 gap-1 px-2 font-mono text-xs text-slate-200 tabular-nums hover:bg-white/10 hover:text-white"
              >
                {fontSize} px
                <CaretDown className="size-3 opacity-75" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-24">
              {fontSizes.map((size) => (
                <DropdownMenuItem
                  key={size}
                  className="justify-between font-mono text-xs tabular-nums"
                  onSelect={() => {
                    setFontSize(size);
                    localStorage.setItem('armilore.logs.fontSize', String(size));
                  }}
                >
                  <span>{size} px</span>
                  {fontSize === size && <Check weight="bold" className="size-3.5 text-primary" />}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => jump(false)}
            disabled={!lines.length}
            className="h-7 px-2 text-xs text-slate-300 hover:bg-white/10 hover:text-white"
          >
            <ArrowUp />
            {t('logs.top')}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => jump(true)}
            disabled={!lines.length && !pausedByScroll}
            className="h-7 px-2 text-xs text-slate-300 hover:bg-white/10 hover:text-white"
          >
            <ArrowDown />
            {t('logs.bottom')}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-pressed={wrap}
            onClick={() => {
              setWrap(!wrap);
              localStorage.setItem('armilore.logs.wrap', wrap ? '0' : '1');
            }}
            className={cn(
              'h-7 px-2 text-xs text-slate-300 hover:bg-white/10 hover:text-white',
              wrap && 'bg-white/10 text-white',
            )}
          >
            <TextAlignLeft weight="regular" className="size-3.5" />
            {t('logs.wrap')}
          </Button>
          <CopyButton
            type="button"
            variant="ghost"
            size="sm"
            showLabel
            text={copyContent ?? joined}
            disabled={!(copyContent ?? joined)}
            className="h-7 px-2 text-xs text-slate-300 hover:bg-white/10 hover:text-white disabled:opacity-35"
          />
          {(downloadFile || showExcerptDownload) && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={!downloadFile && lines.length === 0}
              onClick={downloadFile ?? (() => downloadLog(joined, filename))}
              className="h-7 px-2 text-xs text-slate-300 hover:bg-white/10 hover:text-white disabled:opacity-35"
            >
              <DownloadSimple weight="regular" className="size-3.5" />
              {t(downloadFile ? 'fs.downloadFull' : 'logs.download')}
            </Button>
          )}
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

      {externalFind?.bar}
      {finding && (
        <LogFindBar
          inputRef={findRef}
          value={term}
          onChange={(value) => {
            setPosition(0);
            setTerm(value);
          }}
          status={`${matches.length ? current + 1 : 0} / ${matches.length}`}
          disabled={!matches.length}
          navigate={(offset) => {
            if (matches.length) setPosition((current + offset + matches.length) % matches.length);
          }}
          close={closeFind}
        />
      )}
      {/* Log Canvas */}
      <div
        ref={scrollRef}
        style={{ fontSize }}
        tabIndex={0}
        aria-label={filename}
        onPointerMove={(event) => {
          if (event.buttons === 1 && !window.getSelection()?.isCollapsed) pauseScroll();
        }}
        onPointerUp={(event) => {
          const selection = window.getSelection();
          if (
            selection &&
            !selection.isCollapsed &&
            event.currentTarget.contains(selection.anchorNode)
          )
            pauseScroll();
        }}
        onPointerDown={() => {
          userScroll.current = true;
        }}
        onTouchMove={() => {
          userScroll.current = true;
        }}
        onWheel={() => {
          userScroll.current = true;
        }}
        onKeyDown={(event) => {
          if (['ArrowUp', 'PageUp', 'Home', 'ArrowDown', 'PageDown', 'End'].includes(event.key)) {
            userScroll.current = true;
          }
        }}
        onScroll={(e) => {
          const el = e.currentTarget;
          const distanceFromBottom = el.scrollHeight - el.clientHeight - el.scrollTop;
          const atBottom = distanceFromBottom <= 24;
          const passiveHeightChange =
            !userScroll.current &&
            (contentChanged.current ||
              (lastScrollHeight.current > 0 && el.scrollHeight !== lastScrollHeight.current));

          // Replacing the retained log tail can shrink scrollHeight and move scrollTop by
          // itself. That scroll event must never be treated as a user's upward scroll.
          if (!programmaticScroll.current && !passiveHeightChange) {
            if (atBottom) {
              if (pausedByScroll && !findActive) jump(true);
            } else if (el.scrollTop < lastTop.current) {
              pauseScroll();
            }
          }
          lastTop.current = el.scrollTop;
          lastScrollHeight.current = el.scrollHeight;
          contentChanged.current = false;
          userScroll.current = false;
        }}
        className={cn(
          'h-[clamp(16rem,55dvh,36rem)] overflow-auto overscroll-contain px-3 py-3 font-mono text-xs leading-[1.65] tabular-nums',
          fill && 'min-h-0',
          heightClass,
        )}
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
          <div className={wrap ? 'w-full' : 'min-w-max'}>
            {lines.map((line, i) => (
              <div
                key={i}
                aria-current={i === focused ? true : undefined}
                className={cn(
                  i === focused && 'bg-amber-300/15 ring-1 ring-amber-300/60',
                  'flex gap-3 rounded-[3px] px-1.5 hover:bg-white/[0.04]',
                  wrap ? 'whitespace-pre-wrap break-all' : 'whitespace-pre',
                )}
              >
                <span className="w-[4ch] shrink-0 text-right text-slate-400 select-none">
                  {i + 1}
                </span>
                <span className="min-w-0 flex-1">
                  {highlight && i === 0 ? (
                    <>
                      {line.slice(0, highlight.from)}
                      <mark className="rounded-sm bg-amber-300 text-amber-950">
                        {line.slice(highlight.from, highlight.to)}
                      </mark>
                      {line.slice(highlight.to)}
                    </>
                  ) : (
                    <LogLine text={line} index={i} mode={mode} needle={keyword || search.trim()} />
                  )}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
      {pausedByScroll && !findActive && (
        <div className="absolute bottom-3 left-1/2 flex max-w-[calc(100%-1rem)] -translate-x-1/2 items-center rounded-full border border-white/15 bg-[#1c202b]/95 p-1 shadow-lg backdrop-blur-sm">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => jump(false)}
            className="min-w-0 shrink rounded-full px-2.5 text-xs text-slate-200 hover:bg-white/10 hover:text-white"
          >
            <ArrowUp />
            <span className="truncate">{t('logs.jumpTop')}</span>
          </Button>
          <span aria-hidden className="mx-0.5 h-3.5 w-px shrink-0 bg-white/15" />
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => jump(true)}
            title={t('logs.jumpBottom')}
            className="min-w-0 shrink rounded-full px-2.5 text-xs text-sky-300 hover:bg-white/10 hover:text-sky-200"
          >
            <ArrowDown />
            <span className="truncate tabular-nums">
              {unread ? t('logs.newLines', { count: unread }) : t('logs.jumpBottom')}
            </span>
          </Button>
        </div>
      )}
    </div>
  );
}
