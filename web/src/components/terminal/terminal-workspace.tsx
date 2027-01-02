import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import type { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import {
  ArrowsOut,
  Eraser,
  GearSix,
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

import { toast } from 'sonner';
import { useConfirm } from '@/hooks/use-confirm';
import { SshHosts } from './ssh-hosts';
import { useTerminalPreferences, terminalOptions, type Preferences } from './terminal-preferences';
import { TerminalSettings } from './terminal-settings';

const MIN_FONT_SIZE = 11;
const MAX_FONT_SIZE = 20;
const MAX_TABS = 8;

interface TerminalTab extends TerminalTarget {
  id: number;
  cwd?: string;
  seed: number;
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
  prefs,
  ssh,
  revision,
  register,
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
  ssh?: number;
  revision?: number;
  prefs: Preferences;
  register: (value: Terminal | null) => void;
  dark: boolean;
  onStatusChange: (connected: boolean) => void;
  registerSender: (send: ((text: string) => void) | null) => void;
}) {
  const { t } = useI18n();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const confirm = useConfirm();
  const options = terminalOptions(prefs, dark);
  const notifyTerm = useEffectEvent(register);
  const optionsRef = useRef(options);
  const nodeId = node?.id;
  const binding = node?.binding;

  const notifyStatus = useEffectEvent(onStatusChange);
  const notifySender = useEffectEvent(registerSender);
  const writeSessionClosed = useEffectEvent((term: Terminal) => {
    term.writeln(`\r\n${t('term.sessionClosed')}`);
  });

  useEffect(() => {
    optionsRef.current = terminalOptions(prefs, dark);
    const term = termRef.current;
    const fit = fitRef.current;
    const ws = wsRef.current;
    if (term && fit) {
      term.options = optionsRef.current;
      if (active) {
        fit.fit();
        if (ws?.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
        }
      }
    }
  }, [prefs, dark, active]);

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
      ...optionsRef.current,
    });
    notifyTerm(term);
    termRef.current = term;
    const fit = attachTerminalAddons(term, containerRef.current);
    fitRef.current = fit;

    const query = new URLSearchParams({ cols: String(term.cols), rows: String(term.rows) });
    if (ssh) {
      query.set('ssh', String(ssh));
      query.set('revision', String(revision));
    } else if (nodeId !== undefined && binding) {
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
      notifyTerm(null);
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
  }, [seed, nodeId, binding, cwd, container, shell, ssh, revision]);

  return (
    <div
      ref={containerRef}
      onContextMenu={async (e) => {
        const term = termRef.current;
        if (!term || !navigator.clipboard) return;
        e.preventDefault();
        try {
          const selection = term.getSelection();
          if (selection) {
            await navigator.clipboard.writeText(selection);
            toast.success(t('common.copied'));
            term.clearSelection();
            return;
          }
          const text = await navigator.clipboard.readText();
          if (
            /[\r\n]/.test(text) &&
            !(await confirm({ title: t('term.paste'), description: text, destructive: true }))
          )
            return;
          if (termRef.current === term && containerRef.current?.offsetWidth) {
            term.paste(text);
            term.focus();
          }
        } catch {
          toast.error(t('common.copyManual'));
        }
      }}
      onClick={() => termRef.current?.focus()}
      className={cn('h-full w-full overflow-hidden p-2', active ? 'block' : 'hidden')}
      style={{ backgroundColor: options.theme.background }}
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
  const [prefs, setPrefs] = useTerminalPreferences();
  const { fontSize } = prefs;
  const [drawer, setDrawer] = useState<'settings' | 'ssh'>();
  const [full, setFull] = useState(false);
  const terminals = useRef(new Map<number, Terminal>());
  const setFontSize = (fn: (s: number) => number) =>
    setPrefs((p) => ({ ...p, fontSize: fn(p.fontSize) }));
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
    if (!full || drawer || choosing) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) setFull(false);
    };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [full, drawer, choosing]);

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
    <Card
      className={cn('flex flex-col overflow-hidden', full && 'fixed inset-0 z-40 rounded-none')}
    >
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
          <Button size="sm" variant="outline" onClick={() => setDrawer('ssh')}>
            SSH
          </Button>
          <Button
            size="icon-sm"
            variant="outline"
            aria-label={t('term.appearance')}
            title={t('term.appearance')}
            onClick={() => setDrawer('settings')}
          >
            <GearSix />
          </Button>
          <Button
            size="icon-sm"
            variant="outline"
            aria-label={t('term.clear')}
            title={t('term.clear')}
            onClick={() => terminals.current.get(activeId)?.clear()}
          >
            <Eraser />
          </Button>
          <Button
            size="icon-sm"
            variant="outline"
            aria-label={t('term.full')}
            title={t('term.full')}
            aria-pressed={full}
            onClick={() => setFull((v) => !v)}
          >
            <ArrowsOut />
          </Button>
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
      <DialogPresence>
        {drawer === 'settings' && (
          <TerminalSettings prefs={prefs} change={setPrefs} close={() => setDrawer(undefined)} />
        )}
      </DialogPresence>
      <DialogPresence>
        {drawer === 'ssh' && (
          <SshHosts
            full={tabs.length >= MAX_TABS}
            connect={addTab}
            close={() => setDrawer(undefined)}
          />
        )}
      </DialogPresence>
      <CardContent className={cn('p-0', full && 'min-h-0 flex-1')}>
        <div
          className={cn(
            'flex flex-col lg:flex-row',
            full ? 'h-full' : 'h-[calc(100dvh-238px)] min-h-[420px]',
          )}
        >
          <div
            className="relative min-h-0 min-w-0 flex-1"
            style={{ backgroundColor: terminalOptions(prefs, dark).theme.background }}
          >
            {tabs.map((tab) => (
              <TerminalPane
                key={tab.id}
                active={tab.id === activeTab.id}
                node={tab.node}
                container={tab.container}
                shell={tab.shell}
                cwd={tab.cwd}
                seed={tab.seed}
                prefs={prefs}
                ssh={tab.ssh}
                revision={tab.revision}
                register={(v) => {
                  if (v) terminals.current.set(tab.id, v);
                  else terminals.current.delete(tab.id);
                }}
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
