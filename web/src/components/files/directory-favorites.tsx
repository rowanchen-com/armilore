import { CaretDown, FolderOpen, PencilSimple, PushPinSlash } from '@phosphor-icons/react';
import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { AsyncButton } from '@/components/common/async-button';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { useI18n } from '@/hooks/use-i18n';
import { errorMessage } from '@/lib/api';
import type { Favorite, useDirectoryFavorites } from './use-directory-favorites';

export function DirectoryFavorites({
  favorites,
  disabled,
  navigate,
  openTab,
}: {
  favorites: ReturnType<typeof useDirectoryFavorites>;
  disabled: boolean;
  navigate: (path: string) => void;
  openTab: (path: string) => void;
}) {
  const { t } = useI18n();
  const [editing, setEditing] = useState<Favorite>();
  const [label, setLabel] = useState('');
  const submit = useRef<HTMLButtonElement>(null);
  const invalid = Array.from(label.trim()).length > 64 || /\p{Cc}/u.test(label);
  if (favorites.loadError) {
    return (
      <div className="flex items-center gap-2 text-sm text-destructive" role="alert">
        <span title={favorites.loadError}>{t('fs.favoriteFailed')}</span>
        <Button size="sm" variant="ghost" onClick={favorites.refresh}>
          {t('common.refresh')}
        </Button>
      </div>
    );
  }
  if (!favorites.items.length) return null;
  return (
    <>
      <nav className="flex min-w-0 items-center gap-2 text-xs" aria-label={t('fsx.favorites')}>
        <span className="shrink-0 font-medium text-muted-foreground">{t('fsx.favorites')}</span>
        <div className="flex min-w-0 items-center gap-1.5 overflow-x-auto [scrollbar-width:thin]">
          {favorites.items.map((item) => (
            <div
              key={item.id}
              className="flex max-w-52 shrink-0 items-center rounded-md border bg-muted/35"
            >
              <button
                type="button"
                title={item.path}
                disabled={disabled}
                className="truncate py-1 pr-1 pl-2 hover:text-primary"
                onClick={() => navigate(item.path)}
                onAuxClick={(event) => {
                  if (event.button === 1) {
                    event.preventDefault();
                    openTab(item.path);
                  }
                }}
              >
                {item.label}
              </button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    disabled={disabled || favorites.loading}
                    aria-label={item.label + ' · ' + t('common.actions')}
                  >
                    <CaretDown />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start">
                  <DropdownMenuItem onSelect={() => openTab(item.path)}>
                    <FolderOpen />
                    {t('fs.openInTab')}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={() => {
                      setEditing(item);
                      setLabel(item.label);
                    }}
                  >
                    <PencilSimple />
                    {t('fs.editFavorite')}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onSelect={() =>
                      void favorites.remove(item).catch((e) => toast.error(errorMessage(e)))
                    }
                  >
                    <PushPinSlash />
                    {t('fsx.unpinFavorite')}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          ))}
        </div>
      </nav>
      <Dialog
        open={!!editing}
        onOpenChange={(open) => {
          if (!open) setEditing(undefined);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t('fs.editFavorite')}</DialogTitle>
          </DialogHeader>
          <p className="break-all font-mono text-xs text-muted-foreground">{editing?.path}</p>
          <Input
            autoFocus
            aria-label={t('fs.favoriteLabel')}
            value={label}
            aria-invalid={invalid}
            aria-describedby="favorite-label-hint"
            onFocus={(event) => event.currentTarget.select()}
            onChange={(event) => setLabel(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing && !event.repeat) {
                event.preventDefault();
                submit.current?.click();
              }
            }}
          />
          <p
            id="favorite-label-hint"
            className={invalid ? 'text-sm text-destructive' : 'text-sm text-muted-foreground'}
          >
            {t('fs.favoriteNameHint')}
          </p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditing(undefined)}>
              {t('common.cancel')}
            </Button>
            <AsyncButton
              ref={submit}
              disabled={invalid || label.trim() === editing?.label}
              onClick={async () => {
                if (!editing) return;
                await favorites.save(editing.path, label.trim());
                setEditing(undefined);
              }}
            >
              {t('common.save')}
            </AsyncButton>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
