import { ClipboardAddon } from '@xterm/addon-clipboard';
import { FitAddon } from '@xterm/addon-fit';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { WebglAddon } from '@xterm/addon-webgl';
import type { Terminal } from '@xterm/xterm';
import { observeSize } from '@/lib/viewport/resize';

/**
 * Attaches the standard interactive xterm.js 6 addon stack (fit, clipboard OSC-52,
 * clickable web links, Unicode 11 wide glyphs, and optional GPU WebGL renderer with
 * safe fallback to the built-in DOM/canvas renderer).
 */
export function attachTerminalAddons(term: Terminal, container: HTMLElement): FitAddon {
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.loadAddon(new ClipboardAddon());
  term.loadAddon(new WebLinksAddon());
  const unicode11 = new Unicode11Addon();
  term.loadAddon(unicode11);
  term.unicode.activeVersion = '11';

  term.open(container);

  try {
    const webgl = new WebglAddon();
    webgl.onContextLoss(() => {
      webgl.dispose();
    });
    term.loadAddon(webgl);
  } catch {
    // Gracefully fall back to the default renderer in headless or software-GPU browsers.
  }

  if (container.clientWidth && container.clientHeight) fit.fit();
  return fit;
}

export function observeTerminalSize(
  container: HTMLElement,
  term: Terminal,
  fit: FitAddon,
  socket: WebSocket,
) {
  let cols = 0;
  let rows = 0;
  function sync() {
    if (socket.readyState !== WebSocket.OPEN || !container.clientWidth || !container.clientHeight)
      return;
    fit.fit();
    if (term.cols === cols && term.rows === rows) return;
    cols = term.cols;
    rows = term.rows;
    socket.send(JSON.stringify({ type: 'resize', cols, rows }));
  }
  const stop = observeSize(container, sync);
  socket.addEventListener('open', sync);
  return () => {
    stop();
    socket.removeEventListener('open', sync);
  };
}
