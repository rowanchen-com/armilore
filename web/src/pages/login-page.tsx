import { useEffect, useId, useState, type SubmitEvent } from 'react';
import {
  Eye,
  EyeSlash as EyeOff,
  Key as KeyRound,
  LockKey as Lock,
  MoonStars as Moon,
  Sun,
  UserCircle as User,
} from '@phosphor-icons/react';
import { useLocation, useNavigate } from 'react-router';

import armiloreLogo from '@/assets/armilore.svg';
import { LanguageMenu } from '@/components/language-menu';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Spinner } from '@/components/ui/spinner';
import { useAuth } from '@/hooks/use-auth';
import { useI18n } from '@/hooks/use-i18n';
import { useTheme } from '@/hooks/use-theme';
import { api, ApiRequestError } from '@/lib/api';
import { returnPath } from '@/lib/login-redirect';

export function LoginPage() {
  const { t } = useI18n();
  const { dark, toggleDark } = useTheme();
  const { branding, refreshSession } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const fieldId = useId();

  const pageTitle = t('brand.subtitle');
  useEffect(() => {
    document.title = `${pageTitle} | ${branding.name}`;
  }, [pageTitle, branding.name]);

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPwd, setShowPwd] = useState(false);
  const [mfaRequired, setMfaRequired] = useState(false);
  const [mfaCode, setMfaCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [version, setVersion] = useState('');

  useEffect(() => {
    api
      .get<{ version: string }>('/health', true)
      .then((health) => setVersion(health.version))
      .catch(() => {});
  }, []);

  async function handleSubmit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      const res = await api.post<{ mfa_required?: boolean }>('/auth/login', {
        username: username.trim(),
        password,
        code: mfaRequired ? mfaCode.trim() : '',
      });
      if (res?.mfa_required) {
        setMfaRequired(true);
        setSubmitting(false);
        return;
      }
      await refreshSession();
      // RequireAuth recorded the page the user was on when the session ended.
      navigate(returnPath(location.state), { replace: true });
    } catch (err) {
      if (err instanceof ApiRequestError) {
        setError(err.message || t('login.error'));
      } else {
        setError(t('login.error'));
      }
    } finally {
      setSubmitting(false);
    }
  }

  const usernameId = `${fieldId}-username`;
  const passwordId = `${fieldId}-password`;
  const mfaCodeId = `${fieldId}-mfa-code`;

  return (
    <div className="flex min-h-screen w-full flex-col justify-between bg-shell bg-dot-grid p-4 sm:p-6">
      <div className="flex items-center justify-end gap-1.5">
        <LanguageMenu bordered />
        <Button
          variant="outline"
          size="icon"
          onClick={toggleDark}
          aria-label={t('common.toggleTheme')}
        >
          {dark ? <Sun /> : <Moon />}
        </Button>
      </div>

      <div className="mx-auto my-auto w-full max-w-login py-8">
        <Card className="rounded-[18px] border-border/80 p-7 shadow-[0_2px_6px_rgba(16,18,24,0.04),0_18px_40px_-20px_rgba(16,18,24,0.14)] sm:p-9 dark:border-white/[0.08] dark:shadow-none">
          <div className="mb-7 flex flex-col items-center text-center">
            <div className="mb-3.5 flex size-13 items-center justify-center rounded-[14px] border border-border bg-muted/60 shadow-2xs">
              <img src={branding.logo || armiloreLogo} alt={branding.name} className="size-8" />
            </div>
            <h1 className="break-all text-[22px] font-semibold tracking-[-0.02em] text-foreground">
              {branding.name}
            </h1>
            <p className="mt-1 text-sm text-muted-foreground">{t('brand.subtitle')}</p>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor={usernameId}>{t('login.username')}</Label>
              <div className="relative">
                <User className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  id={usernameId}
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder={t('login.usernamePlaceholder')}
                  autoComplete="username"
                  required
                  className="pl-9"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor={passwordId}>{t('login.password')}</Label>
              <div className="relative">
                <Lock className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  id={passwordId}
                  type={showPwd ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={t('login.passwordPlaceholder')}
                  autoComplete="current-password"
                  required
                  className="pr-10 pl-9"
                />
                <button
                  type="button"
                  onClick={() => setShowPwd((v) => !v)}
                  className="absolute top-1/2 right-2.5 -translate-y-1/2 cursor-pointer rounded p-1 text-muted-foreground hover:text-foreground"
                  aria-label={t('common.showPassword')}
                >
                  {showPwd ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
                </button>
              </div>
            </div>

            {mfaRequired && (
              <div className="space-y-1.5">
                <Label htmlFor={mfaCodeId}>{t('login.mfaCode')}</Label>
                <div className="relative">
                  <KeyRound className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    id={mfaCodeId}
                    value={mfaCode}
                    onChange={(e) => setMfaCode(e.target.value)}
                    placeholder={t('login.mfaPlaceholder')}
                    inputMode="numeric"
                    maxLength={6}
                    required
                    className="pl-9 font-mono tabular-nums"
                  />
                </div>
              </div>
            )}

            {error && (
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}

            <Button
              type="submit"
              disabled={submitting}
              aria-busy={submitting || undefined}
              className="h-[42px] w-full text-[15px]"
            >
              {submitting && <Spinner />}
              {submitting ? t('login.signingIn') : t('login.submit')}
            </Button>
          </form>
        </Card>
      </div>

      {/* A non-breaking space holds the line height until /health answers. */}
      <div className="text-center font-mono text-xs text-muted-foreground tabular-nums">
        {version ? `${branding.name} · v${version}` : '\u00a0'}
      </div>
    </div>
  );
}
