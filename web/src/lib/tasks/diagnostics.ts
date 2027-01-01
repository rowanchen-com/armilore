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
  let packageDownload = false;
  let building = false;
  let fallback = false;
  let currentStage = true;
  const lines = output.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (/^\[(?:progress|rollback)\]/.test(line)) currentStage = false;
    if (running && currentStage) {
      if (/No published .+ yet\. Compiling from (?:pinned )?source/i.test(line)) fallback = true;
      if (
        /^\[build\]|compiling from (?:pinned )?source|^\[\s*\d+%\] Building \S+ object|^\[\d+\/\d+\] Building \S+ object/i.test(
          line,
        )
      ) {
        building = true;
      }
    }
    if (/insufficient available RAM/i.test(line)) {
      const amounts = line.match(/need at least (\d+) MiB, available (\d+) MiB/i);
      return problem(
        amounts
          ? t('tasks.diagnostic.memoryDetail', { required: amounts[1], available: amounts[2] })
          : t('tasks.diagnostic.memory'),
        'tasks.diagnostic.memoryHint',
      );
    }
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
      /no (?:compatible |available )?prebuilt package|prebuilt packages? (?:is |are )?(?:require|unavailable|not available|not found)|select source on systems other than/i.test(
        line,
      )
    ) {
      return problem(t('tasks.diagnostic.prebuilt'), 'tasks.diagnostic.prebuiltHint');
    }
    if (
      /(?:checksum|sha-?256) (?:mismatch|(?:verification |check )?failed|did not match)|(?:invalid backup|malformed) checksum|file verification failed|sha256sum:.*(?:failed|did not match)/i.test(
        line,
      )
    ) {
      return problem(t('tasks.diagnostic.checksum'), 'tasks.diagnostic.checksumHint');
    }
    const lookup = line.match(/package lookup failed \(HTTP (\d{3})\)/i);
    const http =
      lookup ?? line.match(/(?:HTTP(?:\/[\d.]+)? |requested URL returned error: )([45]\d\d)\b/i);
    if (http) {
      const title = t('tasks.diagnostic.http', { code: http[1] });
      if (http[1] === '404' && (lookup || packageDownload)) {
        return problem(
          t('tasks.diagnostic.prebuilt') + ' · ' + title,
          'tasks.diagnostic.prebuiltHint',
        );
      }
      return problem(title, 'tasks.diagnostic.networkHint');
    }
    if (/could not fetch .+\/SHA256SUMS\.txt|cannot download pkg-/i.test(line))
      packageDownload = true;
    if (/cannot download |^curl: \(\d+\)/i.test(line)) downloadFailed = true;
    exitCode ??= line.match(/exited with (?:exit )?(?:status|code):? ([1-9]\d*)\b/i)?.[1];
  }

  if (downloadFailed || packageDownload) {
    return problem(t('tasks.diagnostic.download'), 'tasks.diagnostic.networkHint');
  }
  if (running && building) {
    return {
      variant: fallback ? 'warning' : 'info',
      title: t(fallback ? 'tasks.diagnostic.fallback' : 'tasks.diagnostic.building'),
      advice: t('tasks.diagnostic.buildHint'),
    };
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
