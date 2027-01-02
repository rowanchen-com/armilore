import type { ReactNode, RefObject } from 'react';
import { CaretUp, CaretDown, X } from '@phosphor-icons/react';
import { NativeInput } from '@/components/ui/native-input';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/hooks/use-i18n';

interface Props {
  inputRef: RefObject<HTMLInputElement | null>;
  value: string;
  onChange: (value: string) => void;
  status: ReactNode;
  disabled: boolean;
  controls?: ReactNode;
  hint?: string;
  maxLength?: number;
  navigate: (offset: number) => void;
  close: () => void;
}

export function LogFindBar({
  inputRef,
  value,
  onChange,
  status,
  disabled,
  controls,
  hint,
  maxLength,
  navigate,
  close,
}: Props) {
  const { t } = useI18n();
  return (
    <div className="flex min-w-0 shrink-0 flex-wrap items-center gap-1 border-b border-white/10 bg-[#13161e] px-2 py-1.5 text-xs text-slate-200">
      <NativeInput
        ref={inputRef}
        type="text"
        autoFocus
        spellCheck={false}
        autoComplete="off"
        className="h-7 min-w-32 flex-1 rounded border border-slate-600 bg-black/30 px-2 text-slate-100 placeholder:text-slate-400 focus-visible:outline-2 focus-visible:outline-sky-400"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        maxLength={maxLength}
        placeholder={hint ?? t('logs.findHint')}
        aria-label={hint ?? t('logs.findHint')}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === 'Enter' || event.key === 'F3') {
            event.preventDefault();
            if (!disabled) navigate(event.shiftKey ? -1 : 1);
          }
        }}
      />
      {controls}
      <span className="min-w-12 break-words px-1 text-center tabular-nums" aria-live="polite">
        {status}
      </span>
      {([-1, 1] as const).map((offset) => {
        const label = t(offset < 0 ? 'logs.previousMatch' : 'logs.nextMatch');
        return (
          <Button
            key={offset}
            type="button"
            size="icon-xs"
            variant="ghost"
            title={label}
            aria-label={label}
            disabled={disabled}
            className="text-slate-200 hover:bg-white/10 hover:text-white"
            onClick={() => navigate(offset)}
          >
            {offset < 0 ? <CaretUp /> : <CaretDown />}
          </Button>
        );
      })}
      <Button
        type="button"
        size="icon-xs"
        variant="ghost"
        title={t('common.close')}
        aria-label={t('common.close')}
        className="text-slate-200 hover:bg-white/10 hover:text-white"
        onClick={close}
      >
        <X />
      </Button>
    </div>
  );
}
