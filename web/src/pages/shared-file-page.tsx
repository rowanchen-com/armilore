import { useLocation, useSearchParams } from 'react-router';
import { Card, CardHeader, CardTitle, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { CredentialUsername } from '@/components/common/password-input';
import { Input } from '@/components/ui/input';
import { useI18n } from '@/hooks/use-i18n';
import { apiUrl } from '@/lib/api';

export function SharedFilePage() {
  const { t } = useI18n();
  const { hash } = useLocation();
  const [params] = useSearchParams();
  const token = hash.slice(1);
  const hasToken = /^[0-9a-f]{64}$/.test(token);
  return (
    <Card className="mx-auto max-w-lg">
      <CardHeader>
        <CardTitle>{t('fs.share')}</CardTitle>
      </CardHeader>
      <CardContent>
        {(params.get('invalid') === '1' || !hasToken) && (
          <p role="alert" className="mb-3 text-sm text-destructive">
            {t('fs.invalidShare')}
          </p>
        )}
        {hasToken && (
          <form className="space-y-4" method="post" action={apiUrl('/files/shares/download')}>
            <CredentialUsername value={t('fs.share')} />
            <input type="hidden" name="token" value={token} />
            <Input
              name="code"
              autoComplete="off"
              type="password"
              maxLength={64}
              aria-label={t('fs.shareCode')}
              placeholder={t('fs.shareCode')}
            />
            <Button type="submit">{t('fs.download')}</Button>
          </form>
        )}
      </CardContent>
    </Card>
  );
}
