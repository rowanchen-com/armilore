import {
  Copy,
  DotsThree,
  Plus,
  ShieldSlash,
  Trash as Trash2,
  UploadSimple,
} from '@phosphor-icons/react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useI18n } from '@/hooks/use-i18n';
import { sqlIdentifier } from '@/lib/databases/sql-account';
import type { Inventory, LocalInventory, Selection } from './use-local-inventory';

type Actions = LocalInventory['actions'];

export function LocalActionButton({
  actions,
  action,
  name = '',
  host,
}: {
  actions: Actions;
  action: Selection['action'];
  name?: string;
  host?: string;
}) {
  const { actionLabel, setOperation, disabled } = actions;
  return (
    <Button
      key={action}
      size={name ? 'sm' : 'default'}
      disabled={disabled}
      variant={name ? 'outline' : 'default'}
      className={
        action === 'drop' || action === 'drop-user' || action === 'revoke' ? 'text-destructive' : ''
      }
      onClick={() => {
        setOperation({ action, name, host });
      }}
    >
      {!name && <Plus weight="bold" />}
      {actionLabel(action)}
    </Button>
  );
}

export function LocalRowActions({
  accounts,
  snapshot,
  name,
  host,
  managed,
  actions,
}: {
  accounts: boolean;
  snapshot: Inventory;
  name: string;
  host?: string;
  managed: boolean;
  actions: Actions;
}) {
  const { t } = useI18n();
  const { actionLabel, setOperation, transferring, setTransfer } = actions;
  if (accounts && snapshot.linked_accounts.includes(name)) {
    return <span className="text-xs text-muted-foreground">{t('acct.protected')}</span>;
  }
  const actionable = accounts
    ? sqlIdentifier(name, snapshot.mysql_accounts ? 32 : 63) && name === name.trim()
    : managed;
  if (!actionable) {
    return <span className="text-xs text-muted-foreground">{t('sql.unmanaged')}</span>;
  }

  if (accounts) {
    return (
      <>
        <LocalActionButton actions={actions} action="grant" name={name} host={host} />
        <LocalActionButton actions={actions} action="password" name={name} host={host} />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={t('common.actions')}
              title={t('common.actions')}
            >
              <DotsThree weight="bold" className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-36">
            <DropdownMenuItem
              onSelect={() =>
                setOperation({
                  action: 'revoke',
                  name,
                  host,
                })
              }
            >
              <ShieldSlash className="size-4" />
              {actionLabel('revoke')}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              variant="destructive"
              onSelect={() =>
                setOperation({
                  action: 'drop-user',
                  name,
                  host,
                })
              }
            >
              <Trash2 className="size-4" />
              {actionLabel('drop-user')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </>
    );
  }

  const canImport = Boolean(snapshot.diagnostics && snapshot.sql_import);
  const canCopy = Boolean(snapshot.diagnostics && snapshot.sql_copy);
  const linked = Boolean(
    snapshot.linked_databases.some((db) => db.toLowerCase() === name.toLowerCase()),
  );
  const hasOverflow = canImport || canCopy || !linked;
  return (
    <>
      <LocalActionButton actions={actions} action="tables" name={name} />
      {snapshot.sql_import && <LocalActionButton actions={actions} action="dump" name={name} />}
      {linked && (
        <span title={t('dbRemoval.linked')} className="px-1 text-xs text-muted-foreground">
          {t('acct.protected')}
        </span>
      )}
      {hasOverflow && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={t('common.actions')}
              title={t('common.actions')}
            >
              <DotsThree weight="bold" className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="min-w-40">
            {canImport && (
              <DropdownMenuItem
                disabled={transferring}
                onSelect={() => {
                  if (snapshot.diagnostics)
                    setTransfer({
                      kind: 'import',
                      engine: snapshot.diagnostics,
                      database: name,
                    });
                }}
              >
                <UploadSimple className="size-4" />
                {t('sqlImport.title')}
              </DropdownMenuItem>
            )}
            {canCopy && (
              <DropdownMenuItem
                disabled={transferring}
                onSelect={() => {
                  if (snapshot.diagnostics)
                    setTransfer({
                      kind: 'copy',
                      engine: snapshot.diagnostics,
                      database: name,
                    });
                }}
              >
                <Copy className="size-4" />
                {t('dbCopy.title')}
              </DropdownMenuItem>
            )}
            {(canImport || canCopy) && !linked && <DropdownMenuSeparator />}
            {!linked && (
              <DropdownMenuItem
                variant="destructive"
                onSelect={() => setOperation({ action: 'drop', name })}
              >
                <Trash2 className="size-4" />
                {actionLabel('drop')}
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </>
  );
}
