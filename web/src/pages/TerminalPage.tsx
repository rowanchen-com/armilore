import { useEffect, useRef, useState } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { RefreshCw } from 'lucide-react';
import { wsUrl } from '@/lib/api';
import { useTheme } from '@/contexts/ThemeContext';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';

export function TerminalPage() {
  const { t } = useTheme();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [connected, setConnected] = useState(false);
  const [seed, setSeed] = useState(0);

  useEffect(() => {
    if (!containerRef.current) return;
    const term = new Terminal({
      cursorBlink: true,
      fontSize: 13,
      fontFamily: "'Cascadia Mono', 'JetBrains Mono', Consolas, monospace",
      theme: {
        background: '#0d1117',
        foreground: '#e6edf3',
        cursor: '#2563eb',
      },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(containerRef.current);
    fit.fit();

    const ws = new WebSocket(wsUrl('/ws/terminal'));
    ws.onopen = () => setConnected(true);
    ws.onclose = () => {
      setConnected(false);
      term.writeln('\r\n[session closed]');
    };
    ws.onmessage = (ev) => {
      if (typeof ev.data === 'string') {
        term.write(ev.data);
      }
    };

    const disp = term.onData((chunk) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(chunk);
      }
    });

    const onResize = () => fit.fit();
    window.addEventListener('resize', onResize);

    return () => {
      window.removeEventListener('resize', onResize);
      disp.dispose();
      ws.close();
      term.dispose();
    };
  }, [seed]);

  return (
    <Card className="flex flex-col">
      <CardHeader>
        <div className="flex items-center gap-2.5">
          <CardTitle>
            <span className="ar-title-mark" />
            {t('nav.terminal')}
          </CardTitle>
          <Badge variant={connected ? 'success' : 'secondary'}>
            {connected ? 'Connected' : 'Disconnected'}
          </Badge>
        </div>
        <Button variant="outline" size="sm" onClick={() => setSeed((s) => s + 1)}>
          <RefreshCw className="h-3.5 w-3.5" />
          重连
        </Button>
      </CardHeader>
      <CardContent>
        <div
          ref={containerRef}
          className="h-[calc(100vh-220px)] min-h-[420px] w-full overflow-hidden rounded-[var(--ar-radius-sm)] bg-[#0d1117] p-2"
        />
      </CardContent>
    </Card>
  );
}
