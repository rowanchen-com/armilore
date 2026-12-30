import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useConfirm } from '@/hooks/use-confirm';
import { useI18n } from '@/hooks/use-i18n';
import type { DockerRequirements } from '@/lib/docker/api';
import { DockerIcon } from './docker-icon';
import type { DockerOperationProps } from './use-docker-task';

interface Props {
  requirements?: DockerRequirements;
  needsCompose?: boolean;
  compact?: boolean;
  error?: string;
  pending: boolean;
  retry: () => void;
  submit?: DockerOperationProps['submit'];
}

function validMirror(value: string) {
  if (!value) return true;
  if (!/^https:\/\/[^/?#@\\\s]+\/?$/.test(value) || !URL.canParse(value)) return false;
  return new URL(value).port !== '0';
}

export function DockerSetup({
  requirements,
  needsCompose,
  compact,
  error,
  pending,
  retry,
  submit,
}: Props) {
  const { t } = useI18n();
  const confirm = useConfirm();
  const [mirror, setMirror] = useState('');
  const composeOnly = !!requirements?.engine && needsCompose && !requirements.compose;
  const canSetup = requirements?.can_setup && !!submit;
  const title = composeOnly ? t('dk.setupCompose') : t('dk.setup');
  const value = composeOnly ? '' : mirror.trim();
  const valid = validMirror(value);
  async function install() {
    if (!canSetup || !submit || !valid || pending) return;
    const description = composeOnly
      ? t('dk.composeMissing')
      : [t('dk.setupHint'), value && t('dk.setupMirror'), value].filter(Boolean).join('\n');
    if (await confirm({ title, description })) {
      await submit({ action: 'docker.setup', target: 'docker', confirm: 'docker', value });
    }
  }

  return (
    <div
      className={
        compact
          ? 'grid justify-items-center gap-3 p-3'
          : 'grid justify-items-center gap-4 px-card py-12'
      }
    >
      {!compact && (
        <DockerIcon size={36} className="size-9 max-h-9 max-w-9 shrink-0 text-muted-foreground" />
      )}
      <p role="alert" className="max-w-xl text-center text-sm break-words [overflow-wrap:anywhere]">
        {composeOnly ? t('dk.composeMissing') : error || t('containers.dockerUnavailable')}
      </p>
      {canSetup && !composeOnly && (
        <details className="w-full max-w-md rounded-lg border px-3 py-2 text-sm">
          <summary className="cursor-pointer">{t('dk.setupMirror')}</summary>
          <Input
            className="mt-2"
            type="url"
            autoComplete="off"
            aria-label={t('dk.setupMirror')}
            aria-invalid={!valid}
            aria-describedby={valid ? undefined : 'docker-mirror-error'}
            maxLength={256}
            value={mirror}
            placeholder="https://mirror.example.com"
            disabled={pending}
            onChange={(event) => setMirror(event.target.value)}
          />
          {!valid && (
            <p className="mt-2 text-destructive" id="docker-mirror-error">
              {t('dk.invalidMirror')}
            </p>
          )}
        </details>
      )}
      <div className="flex flex-wrap justify-center gap-2">
        <Button type="button" variant="outline" onClick={retry} disabled={pending}>
          {t('containers.retry')}
        </Button>
        {canSetup && (
          <Button type="button" disabled={pending || !valid} onClick={() => void install()}>
            {title}
          </Button>
        )}
      </div>
    </div>
  );
}
