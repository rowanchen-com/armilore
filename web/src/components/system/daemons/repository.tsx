import { useEffect, useRef, useState } from 'react';
import { GitCommit } from '@phosphor-icons/react';
import { AsyncButton } from '@/components/common/async-button';
import { Input } from '@/components/ui/input';
import { useI18n } from '@/hooks/use-i18n';
import { apiRequest, errorMessage } from '@/lib/api';
import type { GitRevision } from '@/lib/daemon-types';

export interface ReleasePreview {
  working_dir: string;
  revision: GitRevision;
}

interface Props {
  name: string;
  initial?: GitRevision;
  preview?: ReleasePreview;
  onChange: (value?: ReleasePreview) => void;
}

export function Repository({ name, initial, preview, onChange }: Props) {
  const { t } = useI18n();
  const [url, setUrl] = useState(initial?.url ?? '');
  const [branch, setBranch] = useState(initial?.branch ?? 'main');
  const [subdirectory, setSubdirectory] = useState(initial?.subdirectory ?? '');
  const [failure, setFailure] = useState('');
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), [name]);

  function invalidate() {
    request.current?.abort();
    setFailure('');
    onChange();
  }

  async function resolve() {
    invalidate();
    const controller = new AbortController();
    request.current = controller;
    try {
      const data = await apiRequest<ReleasePreview>('/toolbox/projects/resolve', {
        method: 'POST',
        signal: controller.signal,
        body: JSON.stringify({
          name,
          repository: { url: url.trim(), branch: branch.trim(), subdirectory: subdirectory.trim() },
        }),
      });
      if (!controller.signal.aborted) onChange(data);
    } catch (error) {
      if (!controller.signal.aborted) setFailure(errorMessage(error));
    }
  }

  return (
    <div className="grid min-w-0 gap-2 sm:col-span-2">
      <div className="grid min-w-0 items-end gap-2 sm:grid-cols-[minmax(0,0.8fr)_minmax(0,1fr)_auto]">
        <label className="min-w-0 sm:col-span-3">
          {t('apps.storeSettings.repoUrl')}
          <Input
            type="url"
            autoComplete="off"
            maxLength={512}
            spellCheck={false}
            value={url}
            placeholder="https://git.example.com/team/api.git"
            onChange={(e) => {
              invalidate();
              setUrl(e.target.value);
            }}
          />
        </label>
        <label className="min-w-0">
          {t('apps.storeSettings.repoBranch')}
          <Input
            autoComplete="off"
            maxLength={128}
            spellCheck={false}
            value={branch}
            onChange={(e) => {
              invalidate();
              setBranch(e.target.value);
            }}
          />
        </label>
        <label className="min-w-0">
          {t('project.repoFolder')}
          <Input
            autoComplete="off"
            spellCheck={false}
            value={subdirectory}
            maxLength={256}
            placeholder={t('project.repoRoot')}
            onChange={(e) => {
              invalidate();
              setSubdirectory(e.target.value);
            }}
          />
        </label>
        <AsyncButton
          variant="outline"
          disabled={!name || !url.trim() || !branch.trim()}
          onClick={resolve}
        >
          {t('project.inspect')}
        </AsyncButton>
      </div>
      <p className="text-xs leading-relaxed text-muted-foreground">{t('project.gitHint')}</p>
      {failure && (
        <p role="alert" className="text-xs break-all text-destructive">
          {failure}
        </p>
      )}
      {preview && (
        <div role="status" className="grid min-w-0 gap-1 rounded-md border bg-muted/40 p-2 text-xs">
          <span className="flex items-center gap-1.5">
            <GitCommit className="size-4 shrink-0" aria-hidden />
            {t('set.commit')}
          </span>
          <code className="select-all break-all">{preview.revision.commit}</code>
          <code className="break-all text-muted-foreground">
            {preview.revision.subdirectory && './' + preview.revision.subdirectory + ' → '}
            {preview.working_dir}
          </code>
        </div>
      )}
    </div>
  );
}
