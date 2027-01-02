import {
  Dialog,
  DialogBody,
  DialogHeader,
  DialogTitle,
  DialogContent,
} from '@/components/ui/dialog';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/hooks/use-i18n';

import { options, type Preferences } from './terminal-preferences';
export function TerminalSettings({
  prefs,
  change,
  close,
}: {
  prefs: Preferences;
  change: (v: Preferences) => void;
  close: () => void;
}) {
  const { t } = useI18n();
  const names = {
    fontSize: 'px',
    fontFamily: t('term.font'),
    lineHeight: t('term.height'),
    cursorStyle: t('term.cursor'),
    cursorBlink: t('term.blink'),
    scrollback: t('term.lines'),
    theme: t('set.theme'),
  };
  return (
    <Dialog open onOpenChange={(v) => !v && close()}>
      <DialogContent drawer className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('term.appearance')}</DialogTitle>
        </DialogHeader>
        <DialogBody className="space-y-4">
          {(Object.keys(options) as (keyof Preferences)[]).map((k) => (
            <label key={k} className="block space-y-1.5 text-sm">
              <span>{names[k]}</span>
              <NativeSelect
                value={String(prefs[k])}
                onChange={(e) => {
                  const value = options[k].find((o) => String(o) === e.target.value);
                  if (value !== undefined) change({ ...prefs, [k]: value });
                }}
              >
                {options[k].map((o) => (
                  <NativeSelectOption key={String(o)} value={String(o)}>
                    {typeof o === 'boolean'
                      ? t(o ? 'common.enabled' : 'common.disabled')
                      : k === 'fontFamily'
                        ? String(o).split(',')[0].replaceAll("'", '')
                        : k === 'cursorStyle'
                          ? { block: '█', bar: '│', underline: '▁' }[
                              o as Preferences['cursorStyle']
                            ]
                          : String(o)}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </label>
          ))}
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
