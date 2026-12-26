import { MagnifyingGlass as Search } from '@phosphor-icons/react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useI18n } from '@/hooks/use-i18n';
import type { PhpExtensionItem } from '@/lib/app-catalog';

interface WorkbenchExtensionsTabProps {
  extensions: PhpExtensionItem[];
  extQuery: string;
  extBusySlug: string | null;
  busy: boolean;
  isAdmin: boolean;
  canInstall: boolean;
  canRemove: boolean;
  onQueryChange: (next: string) => void;
  onToggle: (slug: string, install: boolean) => void;
}

export function WorkbenchExtensionsTab({
  extensions,
  extQuery,
  extBusySlug,
  busy,
  isAdmin,
  canInstall,
  canRemove,
  onQueryChange,
  onToggle,
}: WorkbenchExtensionsTabProps) {
  const { t } = useI18n();

  return (
    <div className="space-y-3.5">
      <div className="relative max-w-[320px]">
        <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={extQuery}
          onChange={(e) => onQueryChange(e.target.value)}
          placeholder={t('apps.native.extSearch')}
          className="pl-8"
        />
      </div>

      <div className="overflow-hidden rounded-[10px] border border-border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('sysx.module')}</TableHead>
              <TableHead>{t('sysx.desc')}</TableHead>
              <TableHead>{t('common.status')}</TableHead>
              <TableHead className="text-right">{t('common.actions')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {!extensions.length && (
              <TableRow>
                <TableCell colSpan={4} className="py-8 text-center text-muted-foreground">
                  {t('common.empty')}
                </TableCell>
              </TableRow>
            )}
            {extensions.map((ext) => (
              <TableRow key={ext.slug}>
                <TableCell className="font-mono text-sm font-medium">{ext.name}</TableCell>
                <TableCell className="text-sm text-muted-foreground">
                  {ext.description ||
                    (ext.core ? t('apps.native.extCore') : t('sysx.externalModule'))}
                </TableCell>
                <TableCell>
                  {ext.core && ext.installed ? (
                    <Badge variant="secondary">{t('apps.native.extCore')}</Badge>
                  ) : ext.installed ? (
                    <Badge variant="success">{t('apps.native.extInstalled')}</Badge>
                  ) : (
                    <Badge variant="outline">{t('apps.native.extNotInstalled')}</Badge>
                  )}
                </TableCell>
                <TableCell className="text-right">
                  {ext.core || !ext.manageable ? (
                    <span className="text-sm text-muted-foreground">
                      {ext.core ? '—' : t('sysx.externalModule')}
                    </span>
                  ) : ext.installed ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="default"
                      disabled={!isAdmin || busy || extBusySlug !== null || !canRemove}
                      className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                      onClick={() => onToggle(ext.slug, false)}
                    >
                      {extBusySlug === ext.slug && <Spinner className="size-3" />}
                      {t('apps.native.extRemove')}
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      variant="outline"
                      size="default"
                      disabled={!isAdmin || busy || extBusySlug !== null || !canInstall}
                      onClick={() => onToggle(ext.slug, true)}
                    >
                      {extBusySlug === ext.slug && <Spinner className="size-3" />}
                      {t('apps.native.extInstall')}
                    </Button>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
