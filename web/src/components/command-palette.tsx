import { useEffect } from 'react';
import { useNavigate } from 'react-router';

import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
} from '@/components/ui/command';
import { getVisibleNavGroups } from '@/config/navigation';
import { useTargetPath } from '@/lib/agent-target';
import { useAuth } from '@/hooks/use-auth';
import { useI18n } from '@/hooks/use-i18n';

interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Ctrl/Cmd+K page switcher over the navigation the current role may open. */
export function CommandPalette({ open, onOpenChange }: CommandPaletteProps) {
  const { t } = useI18n();
  const { isAdmin } = useAuth();
  const navigate = useNavigate();
  const targetPath = useTargetPath();

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        onOpenChange(!open);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onOpenChange]);

  return (
    <CommandDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('common.search')}
      description={t('common.search')}
    >
      <CommandInput placeholder={t('common.search')} />
      <CommandList>
        <CommandEmpty>{t('common.empty')}</CommandEmpty>
        {getVisibleNavGroups(isAdmin).map((group) => {
          const groupLabel = t(group.labelKey);
          return (
            <CommandGroup key={group.labelKey}>
              {group.items.map((item) => {
                const Icon = item.icon;
                const label = t(item.labelKey);
                return (
                  <CommandItem
                    key={item.path}
                    value={`${label} ${item.path} ${groupLabel}`}
                    onSelect={() => {
                      navigate(targetPath(item.path));
                      onOpenChange(false);
                    }}
                  >
                    <Icon />
                    <span>{label}</span>
                    <CommandShortcut>{groupLabel}</CommandShortcut>
                  </CommandItem>
                );
              })}
            </CommandGroup>
          );
        })}
      </CommandList>
    </CommandDialog>
  );
}
