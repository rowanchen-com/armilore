import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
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
import { manualExtension } from '@/lib/apps/fields';
import type { AppExtensionItem } from '@/lib/apps/types';

type Predicate = (item: AppExtensionItem) => boolean;
interface Props {
  rows: AppExtensionItem[];
  version: string;
  locked: boolean;
  pending: string[];
  showSelection: boolean;
  canSelect: Predicate;
  checked: Predicate;
  actionable: Predicate;
  toggle: (item: AppExtensionItem) => void;
  onRun: (item: AppExtensionItem) => void;
}

export function ExtensionTable({
  rows,
  version,
  locked,
  pending,
  showSelection,
  canSelect,
  checked,
  actionable,
  toggle,
  onRun,
}: Props) {
  const { t } = useI18n();
  return (
    <div className="overflow-hidden rounded-lg border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t('sysx.module')}</TableHead>
            <TableHead>{t('common.status')}</TableHead>
            <TableHead className="text-right">{t('common.actions')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {!rows.length && (
            <TableRow>
              <TableCell colSpan={3} className="py-8 text-center text-muted-foreground">
                {t('common.empty')}
              </TableCell>
            </TableRow>
          )}
          {rows.map((item) => {
            const external = !item.core && !item.manageable;
            return (
              <TableRow key={item.slug} data-state={checked(item) ? 'selected' : undefined}>
                <TableCell className="min-w-36 whitespace-normal">
                  <div className="flex items-center gap-2.5">
                    {showSelection &&
                      (item.manageable && !item.core ? (
                        <input
                          type="checkbox"
                          className="size-4 shrink-0 cursor-pointer accent-primary disabled:cursor-default"
                          aria-label={item.name}
                          disabled={locked || !canSelect(item)}
                          checked={checked(item)}
                          onChange={() => toggle(item)}
                        />
                      ) : (
                        <span className="size-4 shrink-0" aria-hidden />
                      ))}
                    <div className="min-w-0 [overflow-wrap:anywhere]">
                      <div className="font-medium" title={item.package || item.slug}>
                        {item.name}
                      </div>
                      {!item.installed && manualExtension(item.manual_on, version) && (
                        <p className="mt-0.5 text-xs text-warning">
                          {t('apps.checkExtension', { version })}
                        </p>
                      )}
                      {item.description && (
                        <div className="mt-0.5 text-xs text-muted-foreground">
                          {item.description}
                        </div>
                      )}
                    </div>
                  </div>
                </TableCell>
                <TableCell>
                  <Badge
                    variant={
                      item.core || external ? 'secondary' : item.installed ? 'success' : 'outline'
                    }
                  >
                    {t(
                      item.core
                        ? 'apps.native.extCore'
                        : external
                          ? 'sysx.externalModule'
                          : item.installed
                            ? 'apps.native.extInstalled'
                            : 'apps.native.extNotInstalled',
                    )}
                  </Badge>
                </TableCell>
                <TableCell className="text-right">
                  {item.core || external ? (
                    <span className="text-muted-foreground">—</span>
                  ) : (
                    <Button
                      type="button"
                      size="sm"
                      disabled={locked || !actionable(item)}
                      variant={item.installed ? 'ghost' : 'outline'}
                      className={
                        item.installed
                          ? 'text-destructive hover:bg-destructive/10 hover:text-destructive'
                          : undefined
                      }
                      onClick={() => onRun(item)}
                    >
                      {pending.includes(item.slug) && <Spinner className="size-3" />}
                      {t(item.installed ? 'apps.native.extRemove' : 'apps.native.extInstall')}
                    </Button>
                  )}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
