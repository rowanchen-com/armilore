import { useState } from 'react';
import { Plus } from '@phosphor-icons/react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Table,
  TableHeader,
  TableHead,
  TableBody,
  TableCell,
  TableRow,
} from '@/components/ui/table';
import { useI18n } from '@/hooks/use-i18n';

import { accountName, type SqlAccount } from '@/lib/databases/sql-account';

interface Props {
  mysql: boolean;
  users: SqlAccount[] | null;
  create: () => void;
  manage: (account: SqlAccount) => void;
}

export function RemoteAccounts({ mysql, users, create, manage }: Props) {
  const { t } = useI18n();
  const [filter, setFilter] = useState('');
  const query = filter.trim().toLowerCase();
  const rows = users?.filter((row) => accountName(row).toLowerCase().includes(query));
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          type="search"
          className="min-w-36 flex-1"
          value={filter}
          disabled={!users}
          placeholder={t('acct.search')}
          aria-label={t('acct.search')}
          onChange={(e) => setFilter(e.target.value)}
        />
        <Button onClick={create}>
          <Plus weight="bold" className="size-4" />
          {t('sql.user')}
        </Button>
      </div>
      {!rows ? (
        <p role="alert" className="text-sm text-destructive">
          {t('dbops.usersUnavailable')}
        </p>
      ) : (
        <div className="max-h-[48dvh] overflow-auto rounded-md border [&_[data-slot=table-container]]:overflow-visible">
          <Table>
            <TableHeader className="sticky top-0 z-10 bg-muted">
              <TableRow>
                <TableHead>{t('dbops.username')}</TableHead>
                <TableHead>{t(mysql ? 'dbops.host' : 'dbops.role')}</TableHead>
                <TableHead>{t('common.status')}</TableHead>
                <TableHead className="text-right">{t('common.actions')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {!rows.length && (
                <TableRow>
                  <TableCell colSpan={4} className="py-8 text-center text-muted-foreground">
                    {t('common.empty')}
                  </TableCell>
                </TableRow>
              )}
              {rows.map((user) => (
                <TableRow key={JSON.stringify([user.username, user.host, user.role_id])}>
                  <TableCell className="max-w-56 truncate font-mono" title={user.username}>
                    {user.username || '—'}
                  </TableCell>
                  <TableCell className="max-w-56 truncate font-mono" title={user.host ?? undefined}>
                    {mysql
                      ? user.host
                      : user.superuser
                        ? 'SUPERUSER'
                        : user.login
                          ? 'LOGIN'
                          : 'NOLOGIN'}
                  </TableCell>
                  <TableCell>
                    {user.login == null ? (
                      '—'
                    ) : (
                      <Badge dot variant={user.login ? 'success' : 'outline'}>
                        {t(user.login ? 'acct.allowed' : 'acct.locked')}
                      </Badge>
                    )}
                  </TableCell>
                  <TableCell className="text-right">
                    {user.protected ? (
                      <span className="text-xs text-muted-foreground">{t('acct.protected')}</span>
                    ) : (
                      <Button variant="outline" size="sm" onClick={() => manage(user)}>
                        {t('dbops.manage')}
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </>
  );
}
