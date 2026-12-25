import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { RefreshCw } from 'lucide-react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { useI18n } from '@/hooks/use-i18n';
import { wsUrl } from '@/lib/api';

/** xterm colors; the container behind the terminal uses the same background. */
const TERMINAL_THEME = {
  background: '#0d1117',
  foreground: '#e6edf3',
  cursor: '#2563eb',
};

export function TerminalPage() {
  const { t } = useI18n();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [connected, setConnected] = useState(false);
  const [seed, setSeed] = useState(0);

  // An effect event reads the current locale, so switching languages keeps the session open.
  const writeSessionClosed = useEffectEvent((term: Terminal) => {
    term.writeln(`\r\n${t('term.sessionClosed')}`);
  });

  useEffect(() => {
    if (!containerRef.current) return;
    const term = new Terminal({
      cursorBlink: true,
      fontSize: 13,
      fontFamily: "'Cascadia Mono', 'JetBrains Mono', Consolas, monospace",
      theme: TERMINAL_THEME,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(containerRef.current);
    fit.fit();

    const ws = new WebSocket(wsUrl('/ws/terminal'));
    ws.onopen = () => setConnected(true);
    ws.onclose = () => {
      setConnected(false);
      writeSessionClosed(term);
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
          <CardTitle>{t('nav.terminal')}</CardTitle>
          <Badge variant={connected ? 'success' : 'secondary'}>
            {connected ? t('common.connected') : t('common.disconnected')}
          </Badge>
        </div>
        <Button variant="outline" size="sm" onClick={() => setSeed((s) => s + 1)}>
          <RefreshCw className="size-3.5" />
          {t('common.reconnect')}
        </Button>
      </CardHeader>
      <CardContent>
        <div
          ref={containerRef}
          className="h-[calc(100vh-220px)] min-h-[420px] w-full overflow-hidden rounded-md p-2"
          style={{ backgroundColor: TERMINAL_THEME.background }}
        />
      </CardContent>
    </Card>
  );
}
