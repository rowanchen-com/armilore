import { useEffect, useState } from 'react';
import { toast } from 'sonner';

import { AsyncButton } from '@/components/async-button';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { useI18n } from '@/hooks/use-i18n';
import { api, errorMessage, getBasePath } from '@/lib/api';

interface MfaSetup {
  secret: string;
  qr_data_url: string;
}

export function PasswordMfaCard({ isAdmin }: { isAdmin: boolean }) {
  const { t } = useI18n();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [mfaEnabled, setMfaEnabled] = useState(false);
  const [mfa, setMfa] = useState<MfaSetup | null>(null);
  const [code, setCode] = useState('');

  useEffect(() => {
    let active = true;
    api
      .get<{ enabled: boolean }>('/auth/mfa')
      .then((res) => {
        if (active) setMfaEnabled(res.enabled);
      })
      .catch(() => {
        // initial load fallback
      });
    return () => {
      active = false;
    };
  }, []);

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
        toast.success(t('common.success'));
      }
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  async function changePwd() {
    if (!currentPassword || newPassword.length < 12) {
      toast.error(t('set.passwordInvalid'));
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
        <Badge variant={mfaEnabled ? 'success' : 'secondary'}>
          {t('set.mfa')}: {mfaEnabled ? t('common.enabled') : t('common.disabled')}
        </Badge>
      </CardHeader>
      <CardContent className="space-y-3">
        <Input
          type="password"
          value={currentPassword}
          onChange={(e) => setCurrentPassword(e.target.value)}
          placeholder={t('set.currentPassword')}
        />
        <Input
          type="password"
          value={newPassword}
          onChange={(e) => setNewPassword(e.target.value)}
          placeholder={t('set.newPassword')}
        />
        <AsyncButton onClick={changePwd}>{t('set.updatePassword')}</AsyncButton>
        <div className="space-y-3 border-t pt-4">
          {mfa && (
            <div className="space-y-2">
              {mfa.qr_data_url && (
                <img alt={t('set.mfa')} width={176} height={176} src={mfa.qr_data_url} />
              )}
              <code className="break-all select-text">{mfa.secret}</code>
              <p className="text-xs text-muted-foreground">{t('factor.hint')}</p>
            </div>
          )}
          {(mfa || mfaEnabled) && (
            <Input
              autoComplete="one-time-code"
              inputMode="numeric"
              maxLength={6}
              placeholder={t('factor.code')}
              value={code}
              onChange={(event) => setCode(event.target.value)}
            />
          )}
          <div className="flex gap-2">
            <AsyncButton
              variant="outline"
              disabled={!currentPassword || ((!!mfa || mfaEnabled) && code.length !== 6)}
              onClick={factor}
            >
              {t(mfaEnabled ? 'factor.off' : mfa ? 'factor.enable' : 'factor.setup')}
            </AsyncButton>
            {mfa && (
              <Button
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
        </div>
      </CardContent>
    </Card>
  );
}
