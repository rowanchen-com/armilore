import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { TextDiff } from '@/components/common/text-diff';
import { useI18n } from '@/hooks/use-i18n';
import { formatTimestamp } from '@/lib/format';
import { errorMessage } from '@/lib/api';
import type { AgentTarget } from '@/lib/agent-target';
import { projectDocument, type ComposeVersion, type ProjectDocument } from './compose-document';

type Props = {
  target: string;
  node?: AgentTarget;
  versions: ComposeVersion[];
  text: string;
  dotenv: string;
  load: (doc: ProjectDocument) => void;
  cancel: () => void;
};

export function ComposeHistory({ target, node, versions, text, dotenv, load, cancel }: Props) {
  const { t } = useI18n();
  const [version, setVersion] = useState(versions[0].id);
  const [snapshot, setSnapshot] = useState<ProjectDocument>();
  const [error, setError] = useState('');
  const [tab, setTab] = useState('yaml');
  const labels = {
    archive: t('containers.archiveProject'),
    edit: t('common.edit'),
    deploy: t('containers.saveDeploy'),
  };
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void projectDocument(target, node, signal, version)
      .then((data) => {
        if (signal.aborted) return;
        setSnapshot(data);
      })
      .catch((reason: unknown) => {
        if (!signal.aborted) setError(errorMessage(reason));
      });
    return () => controller.abort();
  }, [node, version, target]);
  return (
    <div className="grid min-w-0 gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <NativeSelect
          wrapperClassName="min-w-0 flex-1"
          aria-label={t('fs.history')}
          value={version}
          onChange={(e) => {
            setSnapshot(undefined);
            setError('');
            setVersion(e.target.value);
            setTab('yaml');
          }}
        >
          {versions.map((item) => (
            <NativeSelectOption value={item.id} key={item.id}>
              {formatTimestamp(item.created_at)} · {labels[item.action]}
            </NativeSelectOption>
          ))}
        </NativeSelect>
        <Tabs value={tab} onValueChange={setTab}>
          <TabsList>
            <TabsTrigger value="yaml">compose.yaml</TabsTrigger>
            <TabsTrigger value="env">.env</TabsTrigger>
          </TabsList>
        </Tabs>
      </div>
      <div className="min-h-32">
        {snapshot ? (
          <>
            {tab === 'env' && !snapshot.env_revision && (
              <p className="mb-2 text-sm text-muted-foreground">{t('containers.noEnv')}</p>
            )}
            <TextDiff
              original={tab === 'env' ? dotenv : text}
              modified={tab === 'env' ? (snapshot.dotenv ?? '') : snapshot.text}
            />
          </>
        ) : (
          <p role="status" className="text-center text-muted-foreground">
            {error || t('common.loading')}
          </p>
        )}
      </div>
      <p className="text-xs leading-relaxed text-muted-foreground">{t('containers.versionHint')}</p>
      <div className="flex items-center justify-end gap-2">
        <Button type="button" variant="outline" onClick={cancel}>
          {t('common.cancel')}
        </Button>
        <Button type="button" disabled={!snapshot} onClick={() => snapshot && load(snapshot)}>
          {t('containers.loadVersion')}
        </Button>
      </div>
    </div>
  );
}
