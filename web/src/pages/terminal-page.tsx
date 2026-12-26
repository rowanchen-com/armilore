import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { ArrowsClockwise as RefreshCw } from '@phosphor-icons/react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { useI18n } from '@/hooks/use-i18n';
import { useTheme } from '@/hooks/use-theme';
import { type AgentTarget } from '@/lib/agent-target';
import { wsUrl } from '@/lib/api';
import { attachTerminalAddons } from '@/lib/xterm-addons';

/** Terminal background shared by xterm and its wrapper container. */
const TERMINAL_BG = '#101114';

export function TerminalPage() {
  return <TerminalWorkspace />;
}
export function TerminalWorkspace({ node }: { node?: AgentTarget }) {
  const { t } = useI18n();
  const { dark } = useTheme();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const darkRef = useRef(dark);
  const nodeId = node?.id;
  const binding = node?.binding;
  const [connected, setConnected] = useState(false);
  const [seed, setSeed] = useState(0);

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

  // An effect event reads the current locale, so switching languages keeps the session open.
  const writeSessionClosed = useEffectEvent((term: Terminal) => {
    term.writeln(`\r\n${t('term.sessionClosed')}`);
  });

  useEffect(() => {
    if (!containerRef.current) return;
    const term = new Terminal({
      allowProposedApi: true,
      cursorBlink: true,
      fontSize: 13,
      fontFamily: "'Cascadia Mono', 'JetBrains Mono', Consolas, monospace",
      theme: {
        background: TERMINAL_BG,
        foreground: '#eceef2',
        cursor: darkRef.current ? '#3b82f6' : '#2563eb',
      },
    });
    termRef.current = term;
    const fit = attachTerminalAddons(term, containerRef.current);

    const query = new URLSearchParams({ cols: String(term.cols), rows: String(term.rows) });
    if (nodeId !== undefined && binding) {
      query.set('binding', binding);
      query.set('kind', 'host');
    }
    const url = nodeId !== undefined ? `/ws/nodes/${nodeId}/terminal` : '/ws/terminal';
    const ws = new WebSocket(wsUrl(url + '?' + query));
    ws.binaryType = 'arraybuffer';
    const onResize = () => {
      fit.fit();
      if (ws.readyState === WebSocket.OPEN)
        ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
    };
    ws.onopen = () => {
      setConnected(true);
      term.focus();
      onResize();
    };
    ws.onclose = () => {
      setConnected(false);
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

    const observer = new ResizeObserver(onResize);
    observer.observe(containerRef.current);

    return () => {
      observer.disconnect();
      ws.onopen = null;
      ws.onclose = null;
      ws.onmessage = null;
      disp.dispose();
      ws.close();
      term.dispose();
      termRef.current = null;
    };
  }, [seed, nodeId, binding]);

  return (
    <Card className="flex flex-col">
      <CardHeader>
        <div className="flex items-center gap-2.5">
          <CardTitle>
            {node && node.name + ' · '}
            {t('nav.terminal')}
          </CardTitle>
          <Badge variant={connected ? 'success' : 'secondary'}>
            {connected ? t('common.connected') : t('common.disconnected')}
          </Badge>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            setConnected(false);
            setSeed((s) => s + 1);
          }}
        >
          <RefreshCw weight="regular" className="size-3.5" />
          {t('common.reconnect')}
        </Button>
      </CardHeader>
      <CardContent>
        <div
          ref={containerRef}
          className="h-[calc(100vh-220px)] min-h-[420px] w-full overflow-hidden rounded-md p-2"
          style={{ backgroundColor: TERMINAL_BG }}
        />
      </CardContent>
    </Card>
  );
}
