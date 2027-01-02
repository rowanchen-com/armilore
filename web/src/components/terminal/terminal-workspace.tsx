import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import type { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import {
  CheckCircle,
  Code,
  Minus,
  MinusCircle,
  Plus,
  ArrowsClockwise as RefreshCw,
  TerminalWindow,
  X,
} from '@phosphor-icons/react';

import { DialogPresence } from '@/components/ui/dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { useI18n } from '@/hooks/use-i18n';
import { useTheme } from '@/hooks/use-theme';
import { type AgentTarget } from '@/lib/agent-target';
import { wsUrl } from '@/lib/api';
import { cn } from '@/lib/utils';
import { attachTerminalAddons, observeTerminalSize } from '@/lib/xterm-addons';
import { TerminalTargetDialog, type TerminalTarget } from './terminal-target-dialog';
import { TerminalSnippetsPanel } from './terminal-snippets';

/** Terminal background shared by xterm and its wrapper container. */
const TERMINAL_BG = '#101114';
const FONT_SIZE_KEY = 'armilore_term_font_size';
const MIN_FONT_SIZE = 11;
const MAX_FONT_SIZE = 20;
const MAX_TABS = 8;

interface TerminalTab extends TerminalTarget {
  id: number;
  cwd?: string;
  seed: number;
}

function readFontSize() {
  try {
    const raw = Number(localStorage.getItem(FONT_SIZE_KEY));
    if (Number.isFinite(raw) && raw >= MIN_FONT_SIZE && raw <= MAX_FONT_SIZE) return raw;
  } catch {
    // ignore storage errors
  }
  return 13;
}

function cwdLabel(cwd?: string) {
  if (!cwd) return '';
  const cleaned = cwd.replace(/[\\/]+$/, '');
  if (!cleaned) return '/';
  return cleaned.split(/[\\/]/).at(-1) || cleaned;
}

function TerminalPane({
  active,
  node,
  container,
  shell,
  cwd,
  seed,
  fontSize,
  dark,
  onStatusChange,
  registerSender,
}: {
  active: boolean;
  container?: string;
  shell?: string;
  node?: AgentTarget;
  cwd?: string;
  seed: number;
  fontSize: number;
  dark: boolean;
  onStatusChange: (connected: boolean) => void;
  registerSender: (send: ((text: string) => void) | null) => void;
}) {
  const { t } = useI18n();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const darkRef = useRef(dark);
  const fontSizeRef = useRef(fontSize);
  const nodeId = node?.id;
  const binding = node?.binding;

  const notifyStatus = useEffectEvent(onStatusChange);
  const notifySender = useEffectEvent(registerSender);
  const writeSessionClosed = useEffectEvent((term: Terminal) => {
    term.writeln(`\r\n${t('term.sessionClosed')}`);
  });

  useEffect(() => {
    darkRef.current = dark;
    if (termRef.current) {
      termRef.current.options.theme = {
        background: TERMINAL_BG,
        foreground: '#eceef2',
        cursor: dark ? '#3b82f6' : '#2563eb',
      };
    }
  }, [dark]);

  useEffect(() => {
    fontSizeRef.current = fontSize;
    const term = termRef.current;
    const fit = fitRef.current;
    const ws = wsRef.current;
    if (term && fit) {
      term.options.fontSize = fontSize;
      if (active) {
        fit.fit();
        if (ws?.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
        }
      }
    }
  }, [fontSize, active]);

  useEffect(() => {
    if (!active) return;
    const frame = window.requestAnimationFrame(() => {
      const term = termRef.current;
      const fit = fitRef.current;
      const ws = wsRef.current;
      if (term && fit) {
        fit.fit();
        if (ws?.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
        }
        term.focus();
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [active]);

  useEffect(() => {
    if (!containerRef.current) return;
    const term = new Terminal({
      allowProposedApi: true,
      cursorBlink: true,
      fontSize: fontSizeRef.current,
      fontFamily: "'Cascadia Mono', 'JetBrains Mono', Consolas, monospace",
      theme: {
        background: TERMINAL_BG,
        foreground: '#eceef2',
        cursor: darkRef.current ? '#3b82f6' : '#2563eb',
      },
    });
    termRef.current = term;
    const fit = attachTerminalAddons(term, containerRef.current);
    fitRef.current = fit;

    const query = new URLSearchParams({ cols: String(term.cols), rows: String(term.rows) });
    if (nodeId !== undefined && binding) {
      query.set('binding', binding);
      query.set('kind', container ? 'container' : 'host');
      if (container) query.set('container', container);
    } else if (cwd) {
      query.set('cwd', cwd);
    }
    if (container) query.set('shell', shell ?? '/bin/sh');
    const url =
      nodeId !== undefined
        ? `/ws/nodes/${nodeId}/terminal`
        : container
          ? '/ws/containers/' + encodeURIComponent(container) + '/exec'
          : '/ws/terminal';
    const ws = new WebSocket(wsUrl(url + '?' + query));
    wsRef.current = ws;
    ws.binaryType = 'arraybuffer';
    notifyStatus(false);

    ws.onopen = () => {
      notifyStatus(true);
      if (containerRef.current?.offsetWidth) term.focus();
    };
    ws.onclose = () => {
      notifyStatus(false);
      writeSessionClosed(term);
    };
    ws.onmessage = (ev) => {
      if (typeof ev.data === 'string') term.write(ev.data);
      else if (ev.data instanceof ArrayBuffer) term.write(new Uint8Array(ev.data));
    };

    const disp = term.onData((chunk) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(chunk);
      }
    });

    notifySender((text: string) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(text);
        term.focus();
      }
    });

    const stopResize = observeTerminalSize(containerRef.current, term, fit, ws);

    return () => {
      notifySender(null);
      notifyStatus(false);
      stopResize();
      ws.onopen = null;
      ws.onclose = null;
      ws.onmessage = null;
      disp.dispose();
      ws.close();
      wsRef.current = null;
      fitRef.current = null;
      term.dispose();
      termRef.current = null;
    };
  }, [seed, nodeId, binding, cwd, container, shell]);

  return (
    <div
      ref={containerRef}
      onClick={() => termRef.current?.focus()}
      className={cn('h-full w-full overflow-hidden p-2', active ? 'block' : 'hidden')}
      style={{ backgroundColor: TERMINAL_BG }}
    />
  );
}

export function TerminalWorkspace({
  node,
  initialCwd,
}: {
  node?: AgentTarget;
  initialCwd?: string;
}) {
  const { t } = useI18n();
  const { dark } = useTheme();
  const [fontSize, setFontSize] = useState(readFontSize);
  const [snippetsOpen, setSnippetsOpen] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const nextIdRef = useRef(2);
  const sendersRef = useRef(new Map<number, (text: string) => void>());

  const [tabs, setTabs] = useState<TerminalTab[]>(() => [
    {
      id: 1,
      node,
      label: node?.name || cwdLabel(initialCwd) || t('agx.localNode'),
      cwd: initialCwd,
      seed: 0,
    },
  ]);
  const [activeId, setActiveId] = useState(1);
  const [connectedMap, setConnectedMap] = useState<Record<number, boolean>>({});

  useEffect(() => {
    try {
      localStorage.setItem(FONT_SIZE_KEY, String(fontSize));
    } catch {
      // ignore storage errors
    }
  }, [fontSize]);

  const activeTab = tabs.find((tab) => tab.id === activeId) ?? tabs[0];
  const activeConnected = Boolean(connectedMap[activeTab.id]);

  function addTab(target: TerminalTarget) {
    if (tabs.length >= MAX_TABS) return;
    const id = nextIdRef.current++;
    setTabs((prev) => [
      ...prev,
      {
        ...target,
        id,
        seed: 0,
        label: prev.some((tab) => tab.label === target.label)
          ? target.label + ' #' + id
          : target.label,
      },
    ]);
    setActiveId(id);
    setChoosing(false);
  }

  function closeTab(id: number) {
    if (tabs.length <= 1) return;
    const idx = tabs.findIndex((tab) => tab.id === id);
    const nextTabs = tabs.filter((tab) => tab.id !== id);
    setTabs(nextTabs);
    sendersRef.current.delete(id);
    setConnectedMap((prev) => {
      const copy = { ...prev };
      delete copy[id];
      return copy;
    });
    if (activeId === id) {
      const fallback = nextTabs[Math.max(0, idx - 1)] ?? nextTabs[0];
      if (fallback) setActiveId(fallback.id);
    }
  }

  function reconnectActive() {
    setConnectedMap((prev) => ({ ...prev, [activeTab.id]: false }));
    setTabs((prev) =>
      prev.map((tab) => (tab.id === activeTab.id ? { ...tab, seed: tab.seed + 1 } : tab)),
    );
  }

  const sendToActive = useCallback(
    (text: string) => {
      sendersRef.current.get(activeTab.id)?.(text);
    },
    [activeTab.id],
  );

  return (
    <Card className="flex flex-col overflow-hidden">
      <CardHeader className="pb-3">
        <div className="flex min-w-0 flex-wrap items-center gap-2.5">
          <CardTitle className="flex items-center gap-2">
            <TerminalWindow className="size-4.5 text-primary" />
            {activeTab.node && activeTab.node.name + ' · '}
            {t('nav.terminal')}
          </CardTitle>
          <Badge variant={activeConnected ? 'success' : 'secondary'}>
            {activeConnected ? t('common.connected') : t('common.disconnected')}
          </Badge>
          {activeTab.cwd && (
            <code
              className="max-w-72 truncate rounded-md border border-border/80 bg-muted/45 px-2 py-0.5 font-mono text-xs text-muted-foreground"
              title={activeTab.cwd}
            >
              {activeTab.cwd}
            </code>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex h-8 items-center rounded-md border border-input bg-card">
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="h-full rounded-r-none"
              disabled={fontSize <= MIN_FONT_SIZE}
              aria-label="A-"
              onClick={() => setFontSize((s) => Math.max(MIN_FONT_SIZE, s - 1))}
            >
              <Minus />
            </Button>
            <span className="min-w-10 border-x border-border/70 px-1.5 text-center font-mono text-xs text-muted-foreground tabular-nums">
              {fontSize}px
            </span>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className="h-full rounded-l-none"
              disabled={fontSize >= MAX_FONT_SIZE}
              aria-label="A+"
              onClick={() => setFontSize((s) => Math.min(MAX_FONT_SIZE, s + 1))}
            >
              <Plus />
            </Button>
          </div>
          <Button
            type="button"
            variant={snippetsOpen ? 'secondary' : 'outline'}
            size="sm"
            aria-pressed={snippetsOpen}
            onClick={() => setSnippetsOpen((v) => !v)}
          >
            <Code className="size-3.5" />
            {t('term.snippets')}
          </Button>
          <Button type="button" variant="outline" size="sm" onClick={reconnectActive}>
            <RefreshCw weight="regular" className="size-3.5" />
            {t('common.reconnect')}
          </Button>
        </div>
      </CardHeader>

      {/* Multi-session Tab Bar */}
      <div className="flex items-center gap-1 overflow-x-auto border-y border-border/80 bg-muted/30 px-3 py-1.5">
        {tabs.map((tab) => {
          const isActive = tab.id === activeTab.id;
          const isConnected = Boolean(connectedMap[tab.id]);
          const connection = t(isConnected ? 'common.connected' : 'common.disconnected');
          return (
            <div
              key={tab.id}
              className={cn(
                'group inline-flex h-8 max-w-44 shrink-0 items-center rounded-md border text-xs font-medium transition-colors',
                isActive
                  ? 'border-border-strong bg-card text-foreground shadow-[0_1px_1px_rgba(16,18,24,0.04)] dark:shadow-none'
                  : 'border-transparent text-muted-foreground hover:bg-muted/70 hover:text-foreground',
              )}
            >
              <button
                type="button"
                aria-pressed={isActive}
                onClick={() => setActiveId(tab.id)}
                className="flex h-full min-w-0 cursor-pointer items-center gap-1.5 px-2.5"
                title={[tab.cwd || tab.label, tab.shell, connection].filter(Boolean).join(' · ')}
              >
                {isConnected ? (
                  <CheckCircle
                    aria-hidden
                    weight="fill"
                    className="size-3.5 shrink-0 text-success"
                  />
                ) : (
                  <MinusCircle aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                )}
                <span className="truncate">{tab.label}</span>
                <span className="sr-only">{connection}</span>
              </button>
              {tabs.length > 1 && (
                <button
                  type="button"
                  onClick={() => closeTab(tab.id)}
                  aria-label={t('term.closeTab')}
                  title={t('term.closeTab')}
                  className="mr-1 inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                >
                  <X className="size-3" />
                </button>
              )}
            </div>
          );
        })}
        {tabs.length < MAX_TABS && (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="size-8 shrink-0"
            aria-label={t('term.newTab')}
            title={t('term.newTab')}
            onClick={() => setChoosing(true)}
          >
            <Plus />
          </Button>
        )}
      </div>

      <DialogPresence>
        {choosing && (
          <TerminalTargetDialog
            initial={activeTab.node}
            onConnect={addTab}
            onClose={() => setChoosing(false)}
          />
        )}
      </DialogPresence>
      <CardContent className="p-0">
        <div className="flex h-[calc(100dvh-238px)] min-h-[420px] flex-col lg:flex-row">
          <div className="relative min-h-0 min-w-0 flex-1" style={{ backgroundColor: TERMINAL_BG }}>
            {tabs.map((tab) => (
              <TerminalPane
                key={tab.id}
                active={tab.id === activeTab.id}
                node={tab.node}
                container={tab.container}
                shell={tab.shell}
                cwd={tab.cwd}
                seed={tab.seed}
                fontSize={fontSize}
                dark={dark}
                onStatusChange={(connected) =>
                  setConnectedMap((prev) =>
                    prev[tab.id] === connected ? prev : { ...prev, [tab.id]: connected },
                  )
                }
                registerSender={(send) => {
                  if (send) sendersRef.current.set(tab.id, send);
                  else sendersRef.current.delete(tab.id);
                }}
              />
            ))}
          </div>
          {snippetsOpen && (
            <TerminalSnippetsPanel
              connected={activeConnected}
              onRun={(cmd) => sendToActive(cmd + '\n')}
              onInsert={(cmd) => sendToActive(cmd)}
              onClose={() => setSnippetsOpen(false)}
            />
          )}
        </div>
      </CardContent>
    </Card>
  );
}
