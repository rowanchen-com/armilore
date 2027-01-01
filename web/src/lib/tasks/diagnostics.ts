import type { MessageKey, Translate } from '@/lib/i18n';

interface TaskDiagnostic {
  variant: 'info' | 'warning' | 'destructive';
  title: string;
  advice: string;
}

export function taskDiagnostic(
  output: string,
  status: string,
  t: Translate,
): TaskDiagnostic | undefined {
  if (status === 'success') return;

  const running = status === 'running';
  const problem = (title: string, advice: MessageKey): TaskDiagnostic => ({
    variant: running ? 'warning' : 'destructive',
    title,
    advice: t(advice),
  });
  if (
    status === 'cancelled' ||
    /process stopped (?:at the request of|by administrator)|cancell?ed by (?:an )?administrator/i.test(
      output,
    )
  ) {
    return {
      variant: 'warning',
      title: t('tasks.diagnostic.cancelled'),
      advice: t('tasks.diagnostic.checkState'),
    };
  }
  if (status === 'timeout' || /(?:\[armilore\]|run\.sh|task) timed out\b/i.test(output)) {
    return problem(t('tasks.diagnostic.timeout'), 'tasks.diagnostic.timeoutHint');
  }

  // Inspect the newest evidence first. The runner's final exit code and download
  // wrappers are less useful than the concrete error that preceded them.
  let exitCode: string | undefined;
  let downloadFailed = false;
  const lines = output.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    const disk = line.match(
      /need at least (\d+) MiB free in (\/[^\s()]+)(?: \(available (\d+) MiB\))?/i,
    );
    if (disk) {
      const [, required, path, available] = disk;
      return problem(
        available
          ? t('tasks.diagnostic.diskDetail', { path, required, available })
          : t('tasks.diagnostic.disk', { path, required }),
        'tasks.diagnostic.diskHint',
      );
    }
    const port = line.match(/TCP port (\d+) is already in use/i);
    if (port) {
      return problem(t('tasks.diagnostic.port', { port: port[1] }), 'tasks.diagnostic.portHint');
    }
    if (
      /(?:checksum|sha-?256) (?:mismatch|(?:verification |check )?failed|did not match)|(?:invalid backup|malformed) checksum|file verification failed|sha256sum:.*(?:failed|did not match)/i.test(
        line,
      )
    ) {
      return problem(t('tasks.diagnostic.checksum'), 'tasks.diagnostic.checksumHint');
    }
    const http = line.match(/(?:HTTP(?:\/[\d.]+)? |requested URL returned error: )([45]\d\d)\b/i);
    if (http)
      return problem(t('tasks.diagnostic.http', { code: http[1] }), 'tasks.diagnostic.networkHint');
    if (/cannot download |^curl: \(\d+\)/i.test(line)) downloadFailed = true;
    exitCode ??= line.match(/exited with (?:exit )?(?:status|code):? ([1-9]\d*)\b/i)?.[1];
  }

  if (downloadFailed) {
    return problem(t('tasks.diagnostic.download'), 'tasks.diagnostic.networkHint');
  }
  if (running && !exitCode) return;
  if (status === 'interrupted')
    return problem(t('tasks.interrupted'), 'tasks.diagnostic.checkState');
  return problem(
    exitCode ? t('tasks.diagnostic.exit', { code: exitCode }) : t('tasks.failed'),
    output.includes('Output hidden because the task contains private input.')
      ? 'tasks.diagnostic.hiddenHint'
      : 'tasks.diagnostic.failedHint',
  );
}
