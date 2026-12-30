import { useState } from 'react';
import { ServerPathField } from '@/components/common/server-path-field';
import { Input } from '@/components/ui/input';
import { useI18n } from '@/hooks/use-i18n';
import type { AgentTarget } from '@/lib/agent-target';

export function ImageArchiveFields({
  name,
  node,
  backupDir,
  path,
  setPath,
}: {
  name: string;
  node?: AgentTarget;
  backupDir?: string;
  path: string;
  setPath: (path: string) => void;
}) {
  const { t } = useI18n();
  const [filename, setFilename] = useState<string>();
  const backup = backupDir ? backupDir + '/docker' : '';
  const archive =
    (name
      .replace(/[^A-Za-z0-9_.-]/g, '-')
      .replace(/^[^a-zA-Z0-9]+/, '')
      .slice(0, 245) || 'image') + '.tar';
  return (
    <>
      {node ? (
        <code className="break-all">{backup}</code>
      ) : (
        <ServerPathField
          directory
          value={path}
          onChange={setPath}
          label={t('containers.exportDir')}
          optional
          initial={backupDir}
          placeholder={backup}
        />
      )}
      <label className="grid gap-1.5">
        {t('backups.fileName')}
        <Input
          name="filename"
          value={filename ?? archive}
          onChange={(e) => setFilename(e.target.value)}
          required
          maxLength={255}
          pattern="[a-zA-Z0-9][a-zA-Z0-9_.\x2D]*\.tar"
        />
      </label>
      <p className="text-xs text-muted-foreground">{t('containers.exportHint')}</p>
    </>
  );
}
