import { useEffect, useState } from 'react';
import { useI18n } from '@/hooks/use-i18n';
import { apiRequest, errorMessage } from '@/lib/api';
import type { InstalledAppInstance } from '@/lib/app-catalog';
import { formatBytes } from '@/lib/format';
import { Spinner } from '@/components/ui/spinner';

type Usage = { cpu: number | null; rss: number; read: number | null; write: number | null };
type Sample = Usage & { units: string[]; processes: (Usage & { pid: number; name: string })[] };
const keys = ['cpu', 'rss', 'read', 'write'] as const;
function display(key: keyof Usage, value: number | null) {
  if (value === null) return '—';
  return key === 'cpu'
    ? value.toFixed(1) + '%'
    : formatBytes(value, 1) + (key === 'rss' ? '' : '/s');
}

export function InstanceUsage({ instance }: { instance: InstalledAppInstance }) {
  const { t } = useI18n();
  const [samples, setSamples] = useState<Sample[]>([]);
  const [failure, setFailure] = useState('');
  const id = instance.install_id;
  const pkg = instance.package;
  useEffect(() => {
    const controller = new AbortController();
    let timer: number | undefined;
    async function read() {
      if (controller.signal.aborted || document.hidden) return;
      timer = undefined;
      try {
        const sample = await apiRequest<Sample>(
          `/apps/${encodeURIComponent(pkg)}/native/usage?install_id=${id}`,
          { method: 'GET', signal: controller.signal, silent: true },
        );
        if (controller.signal.aborted) return;
        setSamples((rows) => [
          ...rows.slice(-29).map((r) => (r.processes.length ? { ...r, processes: [] } : r)),
          sample,
        ]);
        setFailure('');
      } catch (err) {
        if (controller.signal.aborted) return;
        setFailure(errorMessage(err));
        timer = window.setTimeout(read, 15000);
        return;
      }
      timer = window.setTimeout(read, 4500);
    }
    function resume() {
      if (!document.hidden && timer !== undefined) {
        window.clearTimeout(timer);
        timer = undefined;
        void read();
      }
    }
    document.addEventListener('visibilitychange', resume);
    timer = window.setTimeout(read, 0);
    return () => {
      document.removeEventListener('visibilitychange', resume);
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [id, pkg]);
  const latest = samples.at(-1);
  const labels = {
    cpu: 'CPU',
    rss: t('dash.memory'),
    read: t('sysx.ioRead'),
    write: t('sysx.ioWrite'),
  };
  return (
    <section className="space-y-2 text-sm">
      <div className="flex flex-wrap justify-between gap-2 text-muted-foreground">
        <span>{t('sysx.usage')}</span>
        <span className="break-all font-mono">{latest?.units.join(' / ')}</span>
      </div>
      {failure ? (
        <p role="status" className="text-sm text-muted-foreground">
          {failure}
        </p>
      ) : !latest ? (
        <Spinner className="size-4" />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            {keys.map((key) => {
              const values = samples.map((s) => s[key]);
              const max = Math.max(1, ...values.map((v) => v ?? 0));
              return (
                <div key={key} className="min-w-0 rounded-lg border bg-card px-3 py-2">
                  <div className="text-sm text-muted-foreground">{labels[key]}</div>
                  <div className="mt-1 font-mono text-sm font-semibold tabular-nums">
                    {display(key, latest[key])}
                  </div>
                  <svg
                    viewBox="0 0 116 24"
                    preserveAspectRatio="none"
                    aria-hidden="true"
                    className="mt-1 h-6 w-full text-primary"
                  >
                    <path
                      d={values
                        .map((v, i) =>
                          v === null
                            ? ''
                            : (i && values[i - 1] != null ? 'L' : 'M') +
                              (30 - values.length + i) * 4 +
                              ',' +
                              (22 - (20 * v) / max),
                        )
                        .join(' ')}
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={1.5}
                      vectorEffect="non-scaling-stroke"
                    />
                  </svg>
                </div>
              );
            })}
          </div>
          <details>
            <summary className="cursor-pointer text-muted-foreground">
              {t('apps.native.processCount')} / {latest.processes.length}
            </summary>
            <div className="max-h-56 overflow-auto">
              <table className="mt-2 w-full whitespace-nowrap text-right text-sm tabular-nums">
                <thead>
                  <tr>
                    <th className="text-left">PID</th>
                    <th className="text-left">{t('common.name')}</th>
                    {keys.map((k) => (
                      <th key={k}>{labels[k]}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {latest.processes.map((row) => (
                    <tr key={row.pid} className="border-t">
                      <td className="py-1.5 text-left">{row.pid}</td>
                      <td className="text-left">{row.name}</td>
                      {keys.map((k) => (
                        <td key={k} className="pl-2">
                          {display(k, row[k])}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </>
      )}
    </section>
  );
}
