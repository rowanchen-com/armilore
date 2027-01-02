import { TextDiff } from '@/components/common/text-diff';
import { Button } from '@/components/ui/button';
import {
  DialogPresence,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import { useI18n } from '@/hooks/use-i18n';
import type { Configuration } from './use-configuration';

export function ConfigurationReview({ editor }: { editor: Configuration }) {
  return (
    <DialogPresence>
      {editor.latest && editor.profile && <ReviewBody editor={editor} />}
    </DialogPresence>
  );
}

function ReviewBody({ editor }: { editor: Configuration }) {
  const { t } = useI18n();
  const {
    latest,
    profile,
    changedSettings,
    primaryChanged,
    secondaryChanged,
    globalChanged,
    rawPrimary,
    rawSecondary,
    rawGlobal,
    resolve,
    cancelReview,
  } = editor;
  if (!latest || !profile) return null;
  const sameFiles =
    latest.config_path === profile.config_path &&
    latest.global_config_path === profile.global_config_path &&
    latest.secondary_config_path === profile.secondary_config_path;
  const changedSource = changedSettings.some(
    ([key]) => latest.tune_sources[key] !== profile.tune_sources[key],
  );
  const canKeep =
    !changedSource &&
    latest.editable &&
    latest.version === profile.version &&
    sameFiles &&
    changedSettings.every(([key]) => Object.hasOwn(latest.tune, key));
  const comparisons = [
    ...(primaryChanged ? [[latest.config_path, latest.config_content, rawPrimary]] : []),
    ...(secondaryChanged
      ? [[latest.secondary_config_path, latest.secondary_config_content, rawSecondary]]
      : []),
    ...(globalChanged
      ? [
          [
            latest.global_config_path || profile.global_config_path || '',
            latest.global_config_content ?? '',
            rawGlobal,
          ],
        ]
      : []),
    ...(changedSettings.length
      ? [
          [
            t('apps.tab.tune'),
            changedSettings
              .map(([key]) =>
                [latest.tune_sources[key], key + ' = ' + (latest.tune[key] ?? '—')]
                  .filter(Boolean)
                  .join(' · '),
              )
              .join('\n'),
            changedSettings
              .map(([key, value]) =>
                [profile.tune_sources[key], key + ' = ' + value].filter(Boolean).join(' · '),
              )
              .join('\n'),
          ],
        ]
      : []),
  ];
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) cancelReview();
      }}
    >
      <DialogContent className="max-w-4xl">
        <DialogHeader>
          <DialogTitle>{t('fs.serverChanged')}</DialogTitle>
          <DialogDescription>{t('fs.resolveHint')}</DialogDescription>
        </DialogHeader>
        <div className="min-w-0 space-y-3">
          {!canKeep && (
            <p role="alert" className="text-sm text-destructive">
              {t(changedSource ? 'apps.workbench.sourceChanged' : 'apps.runtimeChanged')}
            </p>
          )}
          {comparisons.map(([label, server, draft]) => (
            <div key={label} className="space-y-1">
              <div className="break-all font-mono text-xs">{label}</div>
              <TextDiff original={server} modified={draft} />
            </div>
          ))}
        </div>
        <DialogFooter className="flex-wrap">
          <Button variant="outline" onClick={cancelReview}>
            {t('common.cancel')}
          </Button>
          <Button variant="outline" onClick={() => resolve(false)}>
            {t('fs.loadLatest')}
          </Button>
          <Button disabled={!canKeep} onClick={() => resolve(true)}>
            {t('fs.keepDraft')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
