import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { ArrowsClockwise } from '@phosphor-icons/react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/hooks/use-i18n';
import type { AgentTarget } from '@/lib/agent-target';
import { wsUrl } from '@/lib/api';
import { attachTerminalAddons } from '@/lib/xterm-addons';

const TERMINAL_BG = '#101114';

interface Props {
  node?: AgentTarget;
  target: string;
  name: string;
  onClose: () => void;
}

export function ContainerExecDialog({ node, target, name, onClose }: Props) {
  const { t } = useI18n();
  const writeClosed = useEffectEvent((term: Terminal) =>
    term.writeln('\r\n' + t('term.sessionClosed')),
  );
  const [shell, setShell] = useState('/bin/sh');
  const nodeId = node?.id;
  const binding = node?.binding;
  const [connected, setConnected] = useState(false);
  const [seed, setSeed] = useState(0);
  const hostRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!hostRef.current) return;
    const term = new Terminal({
      allowProposedApi: true,
      cursorBlink: true,
      fontSize: 13,
      fontFamily: "'Cascadia Mono', 'JetBrains Mono', Consolas, monospace",
      theme: { background: TERMINAL_BG, foreground: '#eceef2', cursor: '#3b82f6' },
    });
    const fit = attachTerminalAddons(term, hostRef.current);

    const cols = term.cols || 120;
    const rows = term.rows || 36;
    const query = new URLSearchParams({ shell, cols: String(cols), rows: String(rows) });
    if (nodeId !== undefined && binding) {
      query.set('binding', binding);
      query.set('kind', 'container');
      query.set('container', target);
    }
    const path =
      nodeId !== undefined
        ? `/ws/nodes/${nodeId}/terminal`
        : `/ws/containers/${encodeURIComponent(target)}/exec`;
    const url = wsUrl(path + '?' + query);
    const ws = new WebSocket(url);
    ws.binaryType = 'arraybuffer';
    const encoder = new TextEncoder();
    ws.onopen = () => {
      term.focus();
      setConnected(true);
      fit.fit();
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
      }
    };
    ws.onclose = () => {
      setConnected(false);
      writeClosed(term);
    };
    ws.onmessage = (ev) => {
      if (typeof ev.data === 'string') term.write(ev.data);
      else if (ev.data instanceof ArrayBuffer) term.write(new Uint8Array(ev.data));
    };
    const disp = term.onData((chunk) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(encoder.encode(chunk));
    });
    const onResize = () => {
      fit.fit();
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
      }
    };
    const observer = new ResizeObserver(onResize);
    observer.observe(hostRef.current);

    return () => {
      observer.disconnect();
      ws.onopen = null;
      ws.onmessage = null;
      ws.onclose = null;
      disp.dispose();
      ws.close();
      term.dispose();
    };
  }, [target, shell, seed, nodeId, binding]);

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-4xl">
        <DialogHeader>
          <div className="flex flex-wrap items-center justify-between gap-2 pr-8">
            <div className="flex items-center gap-2">
              <DialogTitle className="font-mono text-sm">
                {t('dk.execTerminal')} · {name}
              </DialogTitle>
              <Badge variant={connected ? 'success' : 'secondary'}>
                {connected ? t('common.connected') : t('common.disconnected')}
              </Badge>
            </div>
            <div className="flex items-center gap-2">
              <NativeSelect
                wrapperClassName="w-32"
                value={shell}
                onChange={(e) => {
                  setConnected(false);
                  setShell(e.target.value);
                }}
              >
                <NativeSelectOption value="/bin/sh">/bin/sh</NativeSelectOption>
                <NativeSelectOption value="/bin/bash">/bin/bash</NativeSelectOption>
                <NativeSelectOption value="/bin/ash">/bin/ash</NativeSelectOption>
                <NativeSelectOption value="/bin/zsh">/bin/zsh</NativeSelectOption>
              </NativeSelect>
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setConnected(false);
                  setSeed((s) => s + 1);
                }}
              >
                <ArrowsClockwise className="size-3.5" />
                {t('common.reconnect')}
              </Button>
            </div>
          </div>
        </DialogHeader>
        <div
          ref={hostRef}
          className="h-[460px] w-full overflow-hidden rounded-md p-2"
          style={{ backgroundColor: TERMINAL_BG }}
        />
      </DialogContent>
    </Dialog>
  );
}
