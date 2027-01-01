import { useState } from 'react';
import { Eye, EyeSlash } from '@phosphor-icons/react';
import { Link } from 'react-router';
import { CopyButton } from '@/components/common/copy-button';
import { AsyncButton } from '@/components/common/async-button';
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
import { errorMessage } from '@/lib/api';
import { dbAddress, profileDatabaseLink } from '@/lib/databases/profiles';
import type { databaseRequest } from './site-database';
import type { ApplyResponse } from './types';

export function SiteSaveResult({
  result,
  domain,
  request,
  loading,
  reload,
  edit,
  onClose,
}: {
  result: ApplyResponse;
  domain: string;
  request?: ReturnType<typeof databaseRequest>['create_database'];
  loading: boolean;
  reload: () => Promise<void>;
  edit?: () => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const [showPassword, setShowPassword] = useState(false);
  const account = request?.account;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent aria-describedby={undefined} allowOutsideInteraction={!account && !loading}>
        <DialogHeader>
          <DialogTitle>
            {result.applied
              ? t('web.applySuccess')
              : request
                ? t('siteLink.savedDisabled')
                : t('web.applyError')}
          </DialogTitle>
        </DialogHeader>
        <div className="space-y-3 text-sm wrap-anywhere">
          <p>
            {domain.trim()} · #{result.id}
            {request && ` · ${request.profile} / ${request.database}`}
          </p>
          {request && (
            <div className="flex items-center gap-2">
              <span>{dbAddress(request.expected)}</span>
              <CopyButton text={dbAddress(request.expected)} variant="ghost" size="icon-sm" />
            </div>
          )}
          {!!result.firewall_errors?.length && (
            <div role="alert" className="space-y-1 text-destructive wrap-anywhere">
              <p>{t('web.firewallFailed')}</p>
              {result.firewall_errors.map(({ port, error }) => (
                <p key={port}>
                  TCP {port} · {errorMessage(error)}
                </p>
              ))}
            </div>
          )}
          {!result.applied && (
            <div role="alert" className="space-y-1 text-destructive">
              <p>
                {t(
                  result.account_failed
                    ? 'siteLink.grantFailed'
                    : request
                      ? 'siteLink.applyFailed'
                      : 'web.savedApplyFailed',
                )}
              </p>
              <p className="max-h-40 overflow-auto whitespace-pre-wrap">
                {result.apply_error ? errorMessage(result.apply_error) : t('web.applyError')}
              </p>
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
          {request && (
            <Button asChild variant="outline">
              <Link
                target="_blank"
                rel="noopener noreferrer"
                to={profileDatabaseLink(request.profile, request.database, result.account_failed)}
              >
                {t('nav.databases')}
              </Link>
            </Button>
          )}
          <Button
            variant={result.applied || result.account_failed ? 'default' : 'outline'}
            onClick={onClose}
          >
            {t('common.close')}
          </Button>
          {!result.applied &&
            !result.account_failed &&
            (edit ? (
              <Button onClick={edit}>{t('web.editSite')}</Button>
            ) : (
              <AsyncButton disabled={loading} onClick={reload}>
                {t(loading ? 'common.loading' : 'common.refresh')}
              </AsyncButton>
            ))}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
