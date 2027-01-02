import { useNavigate } from 'react-router';
import {
  CaretDown,
  CloudArrowDown,
  FilePlus,
  FolderPlus,
  MagnifyingGlass,
  Plus,
  PushPin,
  SlidersHorizontal,
  TerminalWindow,
  Trash,
  UploadSimple,
} from '@phosphor-icons/react';
import { AsyncButton } from '@/components/common/async-button';
import { SearchField } from '@/components/common/search-field';
import { NativeInput } from '@/components/ui/native-input';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useI18n } from '@/hooks/use-i18n';
import { formatBytes } from '@/lib/format';
import { cn } from '@/lib/utils';
import { AddressBar } from './address-bar';
import { DirectoryFavorites } from './directory-favorites';
import { AddDirectoryTab } from './directory-tab-bar';
import type { NameAction } from './types';
import type { useDirectoryFavorites } from './use-directory-favorites';
import type { useFileBrowser } from './use-file-browser';
import type { useFileUpload } from './use-file-upload';

import { RecycleSetting } from '@/components/common/recycle-setting';
import type { useRecycleSetting } from '@/hooks/use-recycle-setting';
interface Props {
  recycle: ReturnType<typeof useRecycleSetting>;
  browser: ReturnType<typeof useFileBrowser>;
  favorites: ReturnType<typeof useDirectoryFavorites>;
  queue: ReturnType<typeof useFileUpload>;
  addressButton: React.Ref<HTMLButtonElement>;
  onCreate: (mode: NameAction) => void;
  onUploadSettings: () => void;
  onFetch: () => void;
  onSearch: () => void;
  onRecovery: () => void;
  onShares: () => void;
}

export function FileToolbar({
  browser,
  favorites,
  queue,
  addressButton,
  onCreate,
  onUploadSettings,
  onFetch,
  onSearch,
  onRecovery,
  onShares,
  recycle,
}: Props) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const {
    directory,
    tabs,
    parent,
    load,
    back,
    forward,
    refresh,
    loading: busy,
    showHidden,
    toggleHidden,
    filter,
    setFilter,
    uploadChunkBytes,
  } = browser;
  const currentFavorite = favorites.items.find((item) => item.path === directory);
  const { uploadInputRef, uploadFiles } = queue;

  return (
    <>
      <div className="flex min-w-0 flex-col gap-2 @min-[76rem]:flex-row @min-[76rem]:items-center">
        <div className="flex min-w-0 flex-1 flex-col gap-2 md:flex-row md:items-center">
          <div className="flex min-w-0 flex-1 items-center gap-1">
            <AddressBar
              addressButton={addressButton}
              key={tabs.active + ':' + directory}
              directory={directory}
              parent={parent}
              load={load}
              openTab={tabs.open}
              back={back}
              forward={forward}
              refresh={refresh}
              loading={busy}
            />
            <AsyncButton
              variant="ghost"
              size="icon-sm"
              disabled={!directory || favorites.loading || !!favorites.loadError}
              aria-label={t(currentFavorite ? 'fsx.unpinFavorite' : 'fsx.pinFavorite')}
              title={t(currentFavorite ? 'fsx.unpinFavorite' : 'fsx.pinFavorite')}
              className={cn(currentFavorite && 'text-primary')}
              onClick={() =>
                currentFavorite ? favorites.remove(currentFavorite) : favorites.save(directory)
              }
            >
              <PushPin weight={currentFavorite ? 'fill' : 'regular'} className="size-4" />
            </AsyncButton>
            {tabs.items.length === 1 && (
              <AddDirectoryTab tabs={tabs} disabled={busy || !directory} />
            )}
          </div>
          <div className="flex items-center gap-2">
            <label className="flex shrink-0 cursor-pointer items-center gap-1.5 px-1 text-sm">
              <NativeInput
                type="checkbox"
                className="accent-primary"
                checked={showHidden}
                onChange={(e) => toggleHidden(e.target.checked)}
              />
              {t('fs.hidden')}
            </label>
            <SearchField
              label={t('fs.filter')}
              value={filter}
              onChange={setFilter}
              className="min-w-0 flex-1 md:w-48 md:flex-none"
            />
          </div>
        </div>
        <div
          className="flex min-w-0 items-center gap-2 overflow-x-auto py-0.5 [scrollbar-width:thin] [&>*]:shrink-0"
          inert={busy || undefined}
        >
          <NativeInput
            ref={uploadInputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              if (e.target.files?.length) void uploadFiles(e.target.files);
            }}
          />
          <div className="inline-flex">
            <Button
              size="sm"
              className="rounded-r-none"
              disabled={!directory}
              onClick={() => queue.choose(false)}
            >
              <UploadSimple className="size-4" />
              {t('fs.upload')}
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  size="sm"
                  disabled={!directory}
                  className="rounded-l-none border-l border-primary-foreground/25 px-2"
                  aria-label={t('fs.upload')}
                >
                  <CaretDown weight="bold" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                <DropdownMenuItem onSelect={() => queue.choose(false)}>
                  <UploadSimple />
                  {t('fs.upload')}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => queue.choose(true)}>
                  <FolderPlus />
                  {t('fs.uploadFolder')}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={onUploadSettings}>
                  <SlidersHorizontal />
                  {t('fs.uploadConcurrency')}
                </DropdownMenuItem>
                {!!uploadChunkBytes && (
                  <DropdownMenuLabel className="max-w-60 border-t mt-1 pt-2 text-xs font-normal whitespace-normal text-muted-foreground">
                    {t('fs.uploadChunkHint', {
                      size: formatBytes(uploadChunkBytes),
                    })}
                  </DropdownMenuLabel>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="sm" disabled={!directory}>
                <Plus weight="bold" className="size-3.5" />
                {t('common.create')}
                <CaretDown weight="bold" className="size-3 text-muted-foreground" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuItem onSelect={() => onCreate('create')}>
                <FilePlus />
                {t('fs.create')}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => onCreate('mkdir')}>
                <FolderPlus />
                {t('fs.mkdir')}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={onFetch}>
                <CloudArrowDown />
                {t('fsx.remoteFetch')}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <Button
            variant="outline"
            size="sm"
            disabled={!directory}
            title="Ctrl / ⌘ + Shift + F"
            onClick={onSearch}
          >
            <MagnifyingGlass className="size-4" />
            {t('fsx.search')}
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={!directory}
            onClick={() => navigate('/terminal?cwd=' + encodeURIComponent(directory))}
          >
            <TerminalWindow className="size-4" />
            {t('term.openHere')}
          </Button>
          <Button variant="outline" size="sm" className="sm:ml-auto" onClick={onRecovery}>
            <Trash className="size-4" />
            {t('fs.bin')}
          </Button>
          <RecycleSetting setting={recycle} compact />
          <Button variant="outline" size="sm" onClick={onShares}>
            {t('fs.shares')}
          </Button>
        </div>
      </div>
      <DirectoryFavorites
        favorites={favorites}
        disabled={busy}
        navigate={load}
        openTab={tabs.open}
      />
    </>
  );
}
