import { memo, type ReactNode } from 'react';
export type LogHighlightMode = 'system' | 'nginx' | 'plain';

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
  while (idx !== -1 && part < 128) {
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

function renderSystemLine(line: string): ReactNode {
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
            : 'text-slate-400';
    return (
      <>
        <span className="text-slate-400">{ts}</span> <span className={levelClass}>{level}</span>{' '}
        <span className="text-emerald-400/85">{target}</span>
        <span className="text-slate-200">{rest}</span>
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
          : 'text-slate-400';
    return (
      <>
        <span className="text-slate-400">{ts}</span> <span className={levelClass}>{lvl}</span>
        <span className="text-slate-200">{rest}</span>
      </>
    );
  }

  return <span className="text-slate-200">{line}</span>;
}

function renderNginxLine(line: string): ReactNode {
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
        <span className="text-slate-400">{ts}</span> <span className={levelClass}>{lvl}</span>
        <span className="text-slate-200">{rest}</span>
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
        <span className="text-cyan-400">{ip}</span>
        <span className="text-slate-400">{mid}</span>
        <span className="text-slate-400">{ts}</span>
        <span className="text-slate-400">{q1}</span>
        <span className="text-sky-300 font-medium">{method}</span>
        <span className="text-amber-100/90">{uri}</span>
        <span className="text-slate-400">{q2}</span> <span className={statusClass}>{status}</span>
        <span className="text-slate-400">{bytes}</span>
        <span className="text-slate-400">{rest}</span>
      </>
    );
  }

  return <span className="text-slate-200">{line}</span>;
}

export const LogLine = memo(function LogLine({
  text,
  mode,
  needle,
  index,
}: {
  text: string;
  mode: LogHighlightMode;
  needle: string;
  index: number;
}) {
  if (needle && text.toLowerCase().includes(needle.toLowerCase())) {
    return <>{highlightSearch(text, needle, String(index))}</>;
  }
  if (mode === 'plain') return <>{text}</>;
  return mode === 'nginx' ? renderNginxLine(text) : renderSystemLine(text);
});
