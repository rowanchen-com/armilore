import { useState } from 'react';
import { Eye, EyeSlash } from '@phosphor-icons/react';
import { Link } from 'react-router';
import { CopyButton } from '@/components/common/copy-button';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useI18n } from '@/hooks/use-i18n';
import { dbAddress, profileDatabaseLink } from '@/lib/databases/profiles';
import type { databaseRequest } from './site-database';
import type { ApplyResponse } from './types';

export function SiteDatabaseResult({
  result,
  domain,
  request,
  onClose,
}: {
  result: ApplyResponse;
  domain: string;
  request: NonNullable<ReturnType<typeof databaseRequest>['create_database']>;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [showPassword, setShowPassword] = useState(false);
  const { profile, database: name, account } = request;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {result.applied ? t('web.applySuccess') : t('siteLink.savedDisabled')}
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-3 text-sm wrap-anywhere">
          <p>
            {domain.trim()} · {profile} / {name}
          </p>
          <div className="flex items-center gap-2">
            <span>{dbAddress(request.expected)}</span>
            <CopyButton text={dbAddress(request.expected)} variant="ghost" size="icon-sm" />
          </div>
          {!result.applied && (
            <div role="alert" className="space-y-1 text-destructive">
              <p>{t(result.account_failed ? 'siteLink.grantFailed' : 'siteLink.applyFailed')}</p>
              <p>{result.apply_error}</p>
            </div>
          )}
          {account && (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <span>
                  {t('dbops.username')} · {account.username}
                </span>
                <CopyButton text={account.username} size="icon-sm" variant="ghost" />
              </div>
              <div className="flex items-center gap-1">
                <Input
                  type={showPassword ? 'text' : 'password'}
                  readOnly
                  autoComplete="off"
                  aria-label={t('dbops.password')}
                  value={account.password}
                  onFocus={(e) => e.currentTarget.select()}
                />
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t('common.showPassword')}
                  aria-pressed={showPassword}
                  onClick={() => setShowPassword(!showPassword)}
                >
                  {showPassword ? <EyeSlash /> : <Eye />}
                </Button>
                <CopyButton text={account.password} size="sm" variant="outline" showLabel />
              </div>
              <p className="text-xs text-muted-foreground">
                {t(result.account_failed ? 'siteLink.attemptedPassword' : 'siteLink.savePassword')}
              </p>
            </>
          )}
        </div>
        <DialogFooter>
          <Button asChild variant="outline">
            <Link
              target="_blank"
              rel="noopener noreferrer"
              to={profileDatabaseLink(profile, name, result.account_failed)}
            >
              {t('nav.databases')}
            </Link>
          </Button>
          <Button onClick={onClose}>{t('common.close')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
