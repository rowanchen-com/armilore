import type { ComponentProps } from 'react';
import { DownloadSimple } from '@phosphor-icons/react';
import { useI18n } from '@/hooks/use-i18n';
import { download, type DownloadSource } from '@/lib/files/download';
import { AsyncButton } from './async-button';

type Props = Pick<
  ComponentProps<typeof AsyncButton>,
  'variant' | 'size' | 'disabled' | 'className'
> & {
  source: DownloadSource;
  label?: string;
};

export function DownloadButton({ source, label, ...props }: Props) {
  const { t } = useI18n();
  const text = label ?? t('fs.download');
  const icon = props.size?.startsWith('icon');
  return (
    <AsyncButton
      {...props}
      title={icon ? text : undefined}
      aria-label={text}
      onClick={() => download(source, t)}
    >
      <DownloadSimple aria-hidden className="size-4" />
      {!icon && text}
    </AsyncButton>
  );
}
