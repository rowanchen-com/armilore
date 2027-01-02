import { useEffect, useId, useRef, useState } from 'react';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/common/async-button';
import { CopyButton } from '@/components/common/copy-button';
import { FormField } from '@/components/common/form-section';
import { CredentialUsername, PasswordInput } from '@/components/common/password-input';
import { VerificationCodeInput } from '@/components/common/verification-code-input';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { useAuth } from '@/hooks/use-auth';
import { useI18n } from '@/hooks/use-i18n';
import { api, ApiRequestError, errorMessage, getBasePath } from '@/lib/api';
import { NEW_PASSWORD, validPassword } from '@/lib/auth/credentials';

interface MfaSetup {
  secret: string;
  qr_data_url: string;
}

export function PasswordMfaCard({ isAdmin }: { isAdmin: boolean }) {
  const { t } = useI18n();
  const fieldId = useId();
  const username = useAuth().session?.user.username ?? '';
  const passwordButton = useRef<HTMLButtonElement>(null);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [mfaEnabled, setMfaEnabled] = useState<boolean>();
  const [readError, setReadError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [mfa, setMfa] = useState<MfaSetup | null>(null);
  const [code, setCode] = useState('');

  useEffect(() => {
    let active = true;
    api
      .get<{ enabled: boolean }>('/auth/mfa')
      .then((res) => {
        if (active) setMfaEnabled(res.enabled);
      })
      .catch((err: unknown) => {
        if (active) setReadError(errorMessage(err));
      });
    return () => {
      active = false;
    };
  }, [refresh]);

  async function factor() {
    const action = mfaEnabled ? 'disable' : mfa ? 'enable' : 'setup';
    try {
      const result = await api.post<MfaSetup>('/auth/mfa', {
        action,
        secret: mfa?.secret || '',
        password: currentPassword,
        code,
      });
      if (action === 'setup') {
        setMfa(result);
      } else {
        setMfa(null);
        setCode('');
        setCurrentPassword('');
        setMfaEnabled(action === 'enable');
        toast.success(t('common.changesSaved'));
      }
    } catch (err) {
      if (err instanceof ApiRequestError && err.message === 'MFA enrollment expired') {
        setMfa(null);
        setCode('');
      }
      toast.error(errorMessage(err));
    }
  }

  async function changePwd() {
    if (!currentPassword) {
      toast.error(t('set.passwordInvalid'));
      return;
    }
    if (!validPassword(newPassword, NEW_PASSWORD)) {
      toast.error(t('set.passwordRule', NEW_PASSWORD));
      return;
    }
    try {
      await api.post('/auth/password', {
        current_password: currentPassword,
        new_password: newPassword,
      });
      setCurrentPassword('');
      setNewPassword('');
      window.location.replace(getBasePath() + '/login');
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{isAdmin ? t('set.password') : t('set.accountPassword')}</CardTitle>
        {mfaEnabled !== undefined && (
          <Badge variant={mfaEnabled ? 'success' : 'secondary'}>
            {t('set.mfa')}: {mfaEnabled ? t('common.enabled') : t('common.disabled')}
          </Badge>
        )}
      </CardHeader>
      <CardContent className="space-y-4">
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            passwordButton.current?.click();
          }}
        >
          <CredentialUsername id={`${fieldId}-username`} value={username} />
          <FormField label={t('set.currentPassword')} htmlFor={`${fieldId}-current`}>
            <PasswordInput
              id={`${fieldId}-current`}
              autoComplete="current-password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              placeholder={t('set.currentPassword')}
            />
          </FormField>
          <FormField label={t('set.newPassword')} htmlFor={`${fieldId}-new`}>
            <PasswordInput
              id={`${fieldId}-new`}
              autoComplete="new-password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder={t('set.newPassword')}
            />
          </FormField>
          <AsyncButton ref={passwordButton} onClick={changePwd}>
            {t('set.updatePassword')}
          </AsyncButton>
        </form>

        <div className="space-y-3 border-t border-border/80 pt-4">
          {mfa && (
            <div className="space-y-3 rounded-lg border border-border/80 bg-muted/25 p-4">
              {mfa.qr_data_url && (
                <div className="inline-flex rounded-lg border bg-white p-2">
                  <img alt={t('set.mfa')} width={160} height={160} src={mfa.qr_data_url} />
                </div>
              )}
              <div className="flex items-center gap-2 rounded-md border bg-card px-3 py-2">
                <code className="min-w-0 flex-1 break-all font-mono text-xs select-all">
                  {mfa.secret}
                </code>
                <CopyButton text={mfa.secret} size="icon-sm" variant="ghost" />
              </div>
              <p className="text-xs leading-relaxed text-muted-foreground">{t('factor.hint')}</p>
            </div>
          )}
          {(mfa || mfaEnabled) && (
            <FormField label={t('factor.code')} htmlFor={`${fieldId}-mfa`}>
              <VerificationCodeInput
                id={`${fieldId}-mfa`}
                placeholder={t('factor.code')}
                value={code}
                onValueChange={setCode}
              />
            </FormField>
          )}
          {readError ? (
            <div className="flex flex-wrap items-center gap-2">
              <span role="alert" className="text-sm text-destructive">
                {readError}
              </span>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setReadError('');
                  setRefresh((n) => n + 1);
                }}
              >
                {t('common.refresh')}
              </Button>
            </div>
          ) : mfaEnabled === undefined ? (
            <p role="status" className="text-sm text-muted-foreground">
              {t('set.mfa')} · {t('common.loading')}
            </p>
          ) : (
            <div className="flex flex-wrap gap-2">
              <AsyncButton
                variant="outline"
                disabled={!currentPassword || ((!!mfa || mfaEnabled) && code.length !== 6)}
                onClick={factor}
              >
                {t(mfaEnabled ? 'factor.off' : mfa ? 'factor.enable' : 'factor.setup')}
              </AsyncButton>
              {mfa && (
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => {
                    setCode('');
                    setMfa(null);
                  }}
                >
                  {t('common.cancel')}
                </Button>
              )}
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
